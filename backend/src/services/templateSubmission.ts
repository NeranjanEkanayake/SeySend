import type { Prisma } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";
import { prisma } from "../lib/prisma.js";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
import { mayExecute, wabaId } from "../auth/templatePermissions.js";
import {
  storedDraft,
  deliveryValidity,
  submissionRestriction,
  metaPayload,
  type Draft,
} from "../whatsapp/templateValidation.js";
import { catalog, confirmIdentity, createRemote } from "../whatsapp/templateManagement.js";
import { GraphFailure, type CatalogTemplate } from "../whatsapp/catalog.js";
import { current, audit, stale } from "./templateManagement.js";

// The committed QUEUED row is the durable outbox. API availability never depends on Redis enqueue.
export async function enqueueSubmission(actorId: string, id: string, revision: number) {
  return prisma.$transaction(async (tx) => {
    const item = await tx.managedTemplate.findFirst({
      where: { ...current, id, revision, workflow: "DRAFT" },
    });
    if (!item) throw stale();
    const snapshot = storedDraft.parse({
      name: item.name,
      language: item.language,
      category: item.category,
      body: item.body,
      ...(item.header && { header: item.header }),
      ...(item.footer && { footer: item.footer }),
      variables: item.variables,
      message_send_ttl_seconds: deliveryValidity,
      samples: item.samples,
    });
    const restriction = submissionRestriction(snapshot.language);
    if (restriction) throw badRequest(restriction);
    const changed = await tx.managedTemplate.updateMany({
      where: { ...current, id, revision, workflow: "DRAFT" },
      data: { workflow: "SUBMITTING" },
    });
    if (!changed.count) throw stale();
    const entry = await tx.templateSubmission.create({
      data: { wabaId, templateId: id, actorId, revision, snapshot },
    });
    await audit(tx, actorId, "submission.queued", entry.id);
    return { submissionId: entry.id };
  });
}

type Remote = { id: string; status: string; category?: string };
async function finish(
  tx: Prisma.TransactionClient,
  id: string,
  from: string,
  state: string,
  errorCode?: string,
  remote?: Remote,
  resolution?: { actorId: string; snapshot: Draft },
) {
  const frozen = resolution?.snapshot;
  const changed = await tx.templateSubmission.updateMany({
    where: { wabaId, id, state: from, ...(frozen && { snapshot: { equals: frozen }, metaId: null }) },
    data: {
      state,
      // Keep the original ambiguous attempt's outcome and timestamp. The
      // resolution and its actor have their own timestamped audit record.
      ...(from === "SUBMISSION_UNKNOWN" ? {} : { errorCode: errorCode ?? null, completedAt: new Date() }),
      metaId: remote?.id,
    },
  });
  if (!changed.count) return false;
  const row = await tx.templateSubmission.findUniqueOrThrow({ where: { id } });
  const templateId = row.templateId;
  const updated = await tx.managedTemplate.updateMany({
    where: {
      ...current,
      id: templateId,
      revision: row.revision,
      workflow: from === "SUBMISSION_UNKNOWN" ? from : "SUBMITTING",
      // Recheck the local definition in the same transaction as the link.
      // A stale or inconsistent row must never inherit the remote identity.
      ...(frozen && {
        metaId: null,
        name: frozen.name,
        language: frozen.language,
        category: frozen.category,
        body: frozen.body,
        header: frozen.header ?? null,
        footer: frozen.footer ?? null,
        variables: { equals: frozen.variables ?? [] },
        samples: { equals: frozen.samples },
      }),
    },
    data: {
      workflow: state,
      metaId: remote?.id,
      metaStatus: remote?.status,
      effectiveCategory: remote?.category,
    },
  });
  if (!updated.count) throw stale();
  await audit(tx, resolution?.actorId ?? row.actorId, "submission." + state, id);
  if (remote)
    await tx.templateStatusEvent.create({
      data: {
        wabaId,
        templateId,
        submissionId: id,
        status: remote.status,
        source: from === "SUBMISSION_UNKNOWN" ? "confirmation" : "submission",
      },
    });
  return true;
}

export async function processSubmission(id: string) {
  const row = await prisma.templateSubmission.findFirst({ where: { wabaId, id, state: "QUEUED" } });
  if (!row) return;
  const input = storedDraft.parse(row.snapshot);
  const fail = (code: string) =>
    prisma.$transaction((tx) => finish(tx, id, "QUEUED", "SUBMISSION_FAILED", code));
  if (!(await mayExecute(row.actorId)))
    return fail("NOT_AUTHORIZED");
  if (submissionRestriction(input.language)) return fail("LANGUAGE_UNVERIFIED");
  const { items } = await catalog(true);
  if (items.some((t) => t.name === input.name && t.language === input.language))
    return fail("ALREADY_EXISTS");
  let claimed = false;
  try {
    const remote = await createRemote(input, async () => {
      if (!(await mayExecute(row.actorId))) return false;
      claimed = !!(
        await prisma.templateSubmission.updateMany({
          where: { wabaId, id, state: "QUEUED" },
          data: { state: "POSTING", startedAt: new Date() },
        })
      ).count;
      return claimed;
    });
    if (!remote) return fail("NOT_AUTHORIZED");
    await prisma.$transaction((tx) => finish(tx, id, "POSTING", "SUBMITTED", undefined, remote));
  } catch (err) {
    if (!claimed) throw err; // no POST attempted, durable outbox can retry the preflight
    const certain = err instanceof GraphFailure && [400, 401, 403, 429].includes(err.status);
    const code =
      err instanceof GraphFailure && err.status
        ? "GRAPH_" + err.status + "_" + (err.code ?? 0)
        : "NO_CONFIRMATION";
    await prisma.$transaction((tx) =>
      finish(tx, id, "POSTING", certain ? "SUBMISSION_FAILED" : "SUBMISSION_UNKNOWN", code),
    );
  }
}

export async function recoverInterrupted() {
  const interrupted = await prisma.templateSubmission.findMany({
    where: { wabaId, state: "POSTING", startedAt: { lt: new Date(Date.now() - 120_000) } },
    select: { id: true },
    take: 20,
  });
  for (const { id } of interrupted)
    await prisma.$transaction((tx) => finish(tx, id, "POSTING", "SUBMISSION_UNKNOWN", "INTERRUPTED"));
}

// Meta can omit examples on reads. If returned, compare every positional value.
export function matchesDefinition(item: CatalogTemplate, input: Draft) {
  if (
    item.name !== input.name ||
    item.language !== input.language ||
    !["UTILITY", "MARKETING"].includes(item.category) ||
    (item.parameter_format !== undefined && item.parameter_format !== "POSITIONAL") ||
    (input.message_send_ttl_seconds !== undefined &&
      item.message_send_ttl_seconds !== undefined &&
      item.message_send_ttl_seconds !== deliveryValidity)
  )
    return false;
  const expected = metaPayload(input).components;
  return (
    item.components.length === expected.length &&
    item.components.every((component, index) => {
      const target = expected[index];
      if (component.type !== "BODY" || component.example !== undefined)
        return isDeepStrictEqual(component, target);
      return target.type === "BODY" && isDeepStrictEqual(component, { type: "BODY", text: input.body });
    })
  );
}

// An ambiguous POST is never retried by a worker. Only an owner can resolve it.
export async function resolveUnknown(
  actor: string,
  templateId: string,
  revision: number,
  decision: "confirm_match" | "confirm_absent",
) {
  const row = await prisma.templateSubmission.findFirst({
    where: { templateId, revision, wabaId, state: "SUBMISSION_UNKNOWN" },
  });
  if (!row) throw notFound();
  const owner = async (db: Prisma.TransactionClient) => {
    if (
      !(await db.user.findFirst({
        where: { id: actor, isActive: true, role: "OWNER" },
        select: { id: true },
      }))
    )
      throw forbidden();
  };
  await owner(prisma);
  if (!(await mayExecute(actor))) throw forbidden();
  const input = storedDraft.parse(row.snapshot);
  const { items } = await catalog(true);
  const candidate = items.find((t) => t.name === input.name && t.language === input.language);
  let remote: Remote | undefined;
  if (candidate) {
    if (decision !== "confirm_match")
      throw conflict("A matching name exists. Check ownership in WhatsApp Manager.");
    const item = await confirmIdentity(candidate, input.message_send_ttl_seconds !== undefined);
    if (
      !item.id ||
      item.id !== candidate.id ||
      item.status !== candidate.status ||
      (input.message_send_ttl_seconds !== undefined && item.message_send_ttl_seconds !== deliveryValidity) ||
      candidate.category !== item.category ||
      !matchesDefinition(candidate, input) ||
      !matchesDefinition(item, input)
    ) {
      throw conflict("Remote definition differs. No template linked.");
    }
    remote = { id: item.id, status: item.status, category: item.category };
  } else if (
    decision !== "confirm_absent" ||
    Date.now() - (row.completedAt ?? row.startedAt ?? row.createdAt).getTime() < 5 * 60_000
  ) {
    throw conflict("Check the account and wait at least five minutes before confirming absence.");
  }
  await prisma.$transaction(async (tx) => {
    await owner(tx);
    if (
      !(await finish(
        tx,
        row.id,
        "SUBMISSION_UNKNOWN",
        remote ? "SUBMITTED" : "SUBMISSION_FAILED",
        undefined,
        remote,
        { actorId: actor, snapshot: input },
      ))
    )
      throw stale();
    await audit(tx, actor, "owner." + decision, row.id);
    if (remote && remote.category !== input.category)
      await audit(tx, actor, "owner.reclassified." + input.category + "." + remote.category, row.id);
  });
}
