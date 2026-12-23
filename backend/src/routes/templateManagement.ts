import { Router, type RequestHandler } from "express";
import { randomUUID } from "node:crypto";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { currentUser, requireAuth } from "../auth/middleware.js";
import { authorize, enabled, wabaId } from "../auth/templatePermissions.js";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { conflict, HttpError, notFound } from "../lib/errors.js";
import { draft, edit, revision, languages, draftOnly } from "../whatsapp/templateValidation.js";
import { cached, catalog, rejection } from "../whatsapp/templateManagement.js";
import { GraphFailure } from "../whatsapp/catalog.js";
import { current, createDraft, changeDraft, setGrant } from "../services/templateManagement.js";
import { enqueueSubmission, resolveUnknown } from "../services/templateSubmission.js";
import { reconcile } from "../services/templateSync.js";

export const managementRouter = Router();
const router = managementRouter;
const sensitive = rateLimit({
  windowMs: 60_000,
  limit: 15,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => currentUser(req).id,
  message: { error: "Wait before retrying this action." },
});
const check =
  (right?: Parameters<typeof authorize>[1]): RequestHandler =>
  async (req, res, next) => {
    res.locals.rights = await authorize(currentUser(req), right);
    next();
  };
router.use((req, res, next) => {
  if (!enabled()) throw notFound();
  res.setHeader("X-Request-Id", randomUUID());
  res.setHeader("Cache-Control", "no-store");
  next();
}, requireAuth);

const filters = z.strictObject({
  search: z.string().trim().max(512).default(""),
  category: z.string().max(64).optional(),
  language: z.string().max(20).optional(),
  status: z.string().max(64).optional(),
  page: z.coerce
    .number()
    .int()
    .min(1)
    .max(Math.floor(Number.MAX_SAFE_INTEGER / 50))
    .default(1),
});
router.get("/", check(), async (req, res) => {
  const f = filters.parse(req.query);
  let snapshot = cached();
  let unavailable = config.WA_DRY_RUN;
  if (!unavailable) {
    try {
      snapshot = await catalog();
    } catch {
      snapshot = cached();
      unavailable = true;
    }
  }
  const offset = (f.page - 1) * 20;
  const where: Prisma.ManagedTemplateWhereInput = {
    ...current,
    language: f.language || undefined,
    name: f.search ? { contains: f.search.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" } : undefined,
    AND: [
      f.category
        ? { OR: [{ effectiveCategory: f.category }, { effectiveCategory: null, category: f.category }] }
        : {},
      f.status ? { OR: [{ metaStatus: f.status }, { metaStatus: null, workflow: f.status }] } : {},
    ],
  };
  const remote = snapshot?.items ?? [];
  const [local, count, facets, linked] = await prisma.$transaction(
    [
      prisma.managedTemplate.findMany({
        where,
        skip: offset,
        take: 20,
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        select: {
          id: true,
          name: true,
          language: true,
          category: true,
          effectiveCategory: true,
          body: true,
          header: true,
          footer: true,
          revision: true,
          workflow: true,
          metaStatus: true,
          metaId: true,
          lastSyncedAt: true,
          rejection: true,
        },
      }),
      prisma.managedTemplate.count({ where }),
      prisma.$queryRaw<{ languages: string[]; statuses: string[]; categories: string[] }[]>`
      SELECT array_agg(DISTINCT language) AS languages,
             array_agg(DISTINCT coalesce("metaStatus",workflow)) AS statuses,
             array_agg(DISTINCT coalesce("effectiveCategory",category)) AS categories
      FROM "ManagedTemplate" WHERE "wabaId" = ${wabaId} AND "discardedAt" IS NULL`,
      // Limit the identity lookup to IDs in the bounded Graph snapshot. Never read historical bodies here.
      prisma.$queryRaw<{ ids: string[] }[]>`SELECT array_agg("metaId") AS ids FROM "ManagedTemplate"
      WHERE "wabaId" = ${wabaId} AND "discardedAt" IS NULL AND "metaId" IN
      (SELECT jsonb_array_elements_text(${JSON.stringify(remote.map((r) => r.id))}::jsonb))`,
    ],
    { isolationLevel: "RepeatableRead" },
  );
  const owned = new Set(linked[0].ids ?? []);
  const external = remote
    .filter((i) => !owned.has(i.id!) && i.status !== "DELETED")
    .map((i) => ({
      id: "external-" + i.id,
      name: i.name,
      category: i.category,
      language: i.language,
      workflow: "EXTERNAL",
      metaStatus: i.status,
      rejection: rejection(i),
      body: i.components.find((c) => c.type === "BODY")?.text ?? "",
      header: i.components.find((c) => c.type === "HEADER" && c.format === "TEXT")?.text,
      footer: i.components.find((c) => c.type === "FOOTER")?.text,
      effectiveCategory: i.category,
    }));
  const matches = external.filter(
    (i) =>
      i.name.toLowerCase().includes(f.search.toLowerCase()) &&
      (!f.language || f.language === i.language) &&
      (!f.category || f.category === (i.effectiveCategory ?? i.category)) &&
      (!f.status || f.status === (i.metaStatus ?? i.workflow)),
  );
  const start = Math.max(0, offset - count);
  res.json({
    items: [...local, ...matches.slice(start, start + 20 - local.length)],
    total: count + matches.length,
    statuses: [...new Set([...(facets[0].statuses ?? []), ...external.map((i) => i.metaStatus)])],
    languages,
    draftOnly,
    locales: [...new Set([...(facets[0].languages ?? []), ...external.map((i) => i.language)])],
    categories: [...new Set([...(facets[0].categories ?? []), ...external.map((i) => i.category)])],
    rights: res.locals.rights,
    lastSync: snapshot?.at ?? null,
    unavailable,
  });
});
router.get("/permissions", check("owner"), async (_req, res) => {
  const [admins, grants] = await Promise.all([
    prisma.user.findMany({ where: { role: "ADMIN", isActive: true }, select: { id: true, name: true } }),
    prisma.templatePermission.findMany({ where: { wabaId } }),
  ]);
  res.json({
    admins: admins.map((user) => ({ ...user, grant: grants.find((g) => g.userId === user.id) ?? null })),
  });
});
router.patch("/permissions/:userId", check("owner"), async (req, res) => {
  const grant = z
    .strictObject({ enabled: z.boolean(), canEdit: z.boolean(), canSubmit: z.boolean() })
    .refine((g) => !g.canSubmit || g.canEdit)
    .parse(req.body);
  await setGrant(currentUser(req).id, String(req.params.userId), grant);
  res.sendStatus(204);
});
router.get("/audit", check("owner"), async (req, res) => {
  const { page } = filters.pick({ page: true }).parse(req.query);
  res.json({
    events: await prisma.templateAudit.findMany({
      where: { wabaId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * 50,
      take: 50,
    }),
  });
});
router.post("/sync", sensitive, check("sync"), async (req, res) => {
  z.strictObject({}).parse(req.body);
  res.json({ lastSync: await reconcile("manual", currentUser(req).id) });
});
router.get("/:id", check(), async (req, res) => {
  const { page } = filters.pick({ page: true }).parse(req.query);
  const history = {
    orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }],
    skip: (page - 1) * 20,
    take: 21,
  };
  const item = await prisma.managedTemplate.findFirst({
    where: { ...current, id: String(req.params.id) },
  });
  if (!item) throw notFound();
  const where = { wabaId, templateId: item.id };
  const [submissions, events] = await prisma.$transaction([
    prisma.templateSubmission.findMany({
      where,
      ...history,
      select: { id: true, state: true, createdAt: true, errorCode: true },
    }),
    prisma.templateStatusEvent.findMany({ where, ...history }),
  ]);
  res.json({
    item: { ...item, submissions: submissions.slice(0, 20) },
    events: events.slice(0, 20),
    page,
    more: submissions.length > 20 || events.length > 20,
  });
});
router.post("/", check("edit"), async (req, res) => {
  res.status(201).json({ item: await createDraft(currentUser(req).id, draft.parse(req.body)) });
});
router.patch("/:id", check("edit"), async (req, res) => {
  const { revision, ...data } = edit.parse(req.body);
  res.json({ item: await changeDraft(currentUser(req).id, String(req.params.id), revision, data) });
});
router.delete("/:id", check("edit"), async (req, res) => {
  const input = z.strictObject({ revision }).parse(req.body);
  await changeDraft(currentUser(req).id, String(req.params.id), input.revision);
  res.sendStatus(204);
});
router.post("/:id/submit", sensitive, check("submit"), async (req, res) => {
  const input = z.strictObject({ revision, confirmed: z.literal(true) }).parse(req.body);
  res.status(202).json(await enqueueSubmission(currentUser(req).id, String(req.params.id), input.revision));
});
router.post("/:id/resolve", sensitive, check("owner"), async (req, res) => {
  const input = z
    .strictObject({ revision, decision: z.enum(["confirm_match", "confirm_absent"]) })
    .parse(req.body);
  await resolveUnknown(currentUser(req).id, String(req.params.id), input.revision, input.decision);
  res.sendStatus(204);
});
router.use(((err, _req, _res, next) => {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")
    return next(conflict("This template or submission already exists."));
  if (err instanceof HttpError || err instanceof z.ZodError) return next(err);
  next(
    new HttpError(
      503,
      err instanceof GraphFailure ? "Meta is unavailable. Retry later." : "Template management unavailable.",
    ),
  );
}) as import("express").ErrorRequestHandler);
