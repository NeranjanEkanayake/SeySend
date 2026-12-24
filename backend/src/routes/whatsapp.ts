import express, { Router } from "express";
import { isDeepStrictEqual } from "node:util";
import { config } from "../config.js";
import { enabled, wabaId } from "../auth/templatePermissions.js";
import { prisma } from "../lib/prisma.js";
import { variableHints } from "../whatsapp/templateValidation.js";
import { logger } from "../lib/logger.js";
import { currentUser, requireAuth } from "../auth/middleware.js";
import { assertUserHasLineAccess } from "../lib/access.js";
import { webhookQueue } from "../queues/index.js";
import { signalTemplateChange } from "../queues/templateHints.js";
import { getPickerCacheVersion } from "../whatsapp/templateBudget.js";
import { listTemplates, verifyWebhookSignature, type WaTemplate } from "../whatsapp/client.js";

/* ---------- Meta webhook (public, signature-verified) ---------- */

export const webhookRouter = Router();

/** Meta calls this once when you save the Callback URL in the App Dashboard. */
webhookRouter.get("/", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode === "subscribe" && token === config.WA_WEBHOOK_VERIFY_TOKEN && typeof challenge === "string") {
    res.status(200).type("text/plain").send(challenge);
    return;
  }
  res.sendStatus(403);
});

webhookRouter.post("/", express.raw({ type: "*/*", limit: "5mb" }), async (req, res) => {
  const raw = req.body as Buffer;
  if (!Buffer.isBuffer(raw) || !verifyWebhookSignature(raw, req.get("x-hub-signature-256"))) {
    logger.warn("Rejected webhook with invalid signature");
    res.sendStatus(401);
    return;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    res.sendStatus(400);
    return;
  }
  // Acknowledge fast; Meta retries deliveries that aren't answered quickly.
  const hint = signalTemplateChange(payload);
  await webhookQueue.add("event", { payload });
  if (hint) await Promise.race([hint, new Promise<void>((resolve) => setTimeout(resolve, 500).unref())]);
  res.sendStatus(200);
});

/* ---------- Approved message templates (for the composer) ---------- */

export const templatesRouter = Router();
templatesRouter.use(requireAuth);

type PickerEntry = WaTemplate & { variables?: ReturnType<typeof variableHints.parse> };
let cache: { at: number; ver: string | null; data: PickerEntry[] } | null = null;
let refreshing: Promise<PickerEntry[]> | undefined;
export function clearTemplateCache() {
  cache = null;
}
// Never expose draft samples. Existing pickers can still use positional inputs
// while management is off, during migration or when optional labels are unavailable.
async function withLabels(data: WaTemplate[]): Promise<PickerEntry[]> {
  if (!enabled() || !data.length) return data;
  try {
    const rows = await Promise.race([
      prisma.managedTemplate.findMany({
        where: {
          wabaId,
          workflow: "SUBMITTED",
          discardedAt: null,
          metaId: { in: data.flatMap((t) => (t.id ? [t.id] : [])) },
        },
        select: { name: true, language: true, metaId: true, body: true, variables: true },
        take: data.length,
      }),
      new Promise<null>((resolve) => setTimeout(resolve, 300, null).unref()),
    ]);
    if (!rows) return data;
    const indexed = new Map(rows.map((row) => [row.metaId, row]));
    return data.map((t) => {
      const row = t.id ? indexed.get(t.id) : undefined;
      if (
        !row ||
        row.name !== t.name ||
        row.language !== t.language ||
        row.body !== t.components.find((c) => c.type === "BODY")?.text
      )
        return t;
      const hints = variableHints.safeParse(row.variables);
      return hints.success && hints.data.length ? { ...t, variables: hints.data } : t;
    });
  } catch {
    logger.warn("Template labels unavailable");
    return data;
  }
}
const maxAge = 15 * 60_000;
async function refreshCatalog() {
  const keys = new Set<string>(),
    ids = new Set<string>();
  const previous = cache?.data.map(({ variables: _labels, ...t }) => t);
  const byKey = new Map(previous?.map((t) => [JSON.stringify([t.name, t.language]), t]));
  const byId = new Map(previous?.filter((t) => t.id).map((t) => [t.id, t]));
  try {
    const data = await listTemplates((key, id, approved) => {
      if (!approved || !isDeepStrictEqual(approved, byKey.get(key))) keys.add(key);
      if (id && (!approved || !isDeepStrictEqual(approved, byId.get(id)))) ids.add(id);
    });
    return withLabels(
      data.map(({ name, language, status, category, components, id }) => ({
        name,
        language,
        status,
        category,
        components,
        ...(id && { id }),
      })),
    );
  } catch {
    // An incomplete page set may revoke known approvals but can never grant new ones.
    if (cache)
      cache.data = cache.data.filter(
        (t) => !keys.has(JSON.stringify([t.name, t.language])) && !(t.id && ids.has(t.id)),
      );
    logger.warn({ cached: !!cache, removedKeys: keys.size }, "WhatsApp template catalog refresh failed");
    throw new Error("Catalog unavailable");
  }
}

templatesRouter.get("/", async (req, res) => {
  const requestedPhoneId = typeof req.query.phoneNumberId === "string" ? req.query.phoneNumberId.trim() : "";
  if (requestedPhoneId && req.user) {
    await assertUserHasLineAccess(currentUser(req), requestedPhoneId);
    // If this line belongs to a different WABA than the default configured WABA, do not expose unrelated WABA templates.
    const line = await prisma.waPhoneLine.findUnique({
      where: { phoneNumberId: requestedPhoneId },
      select: { wabaId: true },
    });
    if (line?.wabaId && wabaId && line.wabaId !== wabaId) {
      res.json({ templates: [] });
      return;
    }
  }
  const version = await getPickerCacheVersion();
  const invalidated = !!(version && cache && cache.ver !== version);
  if (!cache || invalidated || Date.now() - cache.at > 5 * 60_000 || req.query.refresh === "1") {
    refreshing ??= refreshCatalog().finally(() => {
      refreshing = undefined;
    });
    try {
      const data = await refreshing;
      cache = { at: Date.now(), ver: version, data };
    } catch {
      if (!cache || Date.now() - cache.at >= maxAge) {
        res.status(503).json({ error: "Unable to refresh WhatsApp templates. Please retry." });
        return;
      }
      res.setHeader("X-Template-Catalog-Stale", "1");
    }
  }
  res.json({
    templates: cache.data.map((t) => {
      const body = t.components.find((c) => c.type === "BODY")?.text ?? "";
      const header = t.components.find((c) => c.type === "HEADER" && c.format === "TEXT")?.text;
      const footer = t.components.find((c) => c.type === "FOOTER")?.text;
      return {
        name: t.name,
        language: t.language,
        category: t.category,
        body,
        ...(t.variables && { variables: t.variables }),
        ...(header && { header }),
        ...(footer && { footer }),
        paramCount: (body.match(/\{\{\d+\}\}/g) ?? []).length,
        hasMediaHeader: t.components.some((c) => c.type === "HEADER" && c.format && c.format !== "TEXT"),
      };
    }),
  });
});
