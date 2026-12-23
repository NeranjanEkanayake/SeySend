import { prisma } from "../lib/prisma.js";
import { wabaId } from "../auth/templatePermissions.js";
import { catalog, rejection, verifyTemplateAbsent } from "../whatsapp/templateManagement.js";
import {
  bumpPickerCacheVersion,
  clearTemplateAbsence,
  recordTemplateAbsence,
} from "../whatsapp/templateBudget.js";
import { clearTemplateCache } from "../routes/whatsapp.js";
import { current, audit } from "./templateManagement.js";

// Webhooks are wake-ups only. Never apply untrusted or out-of-order event state.
export async function reconcile(source: "manual" | "schedule" | "webhook", actorId: string | null = null) {
  // catalog(true) fails closed on API errors, rate limits, incomplete pagination or conflicts.
  const snapshot = await catalog(true);
  const byId = new Map(snapshot.items.map((i) => [i.id, i]));
  let after = "";
  let changedAny = false;
  for (;;) {
    const managed = await prisma.managedTemplate.findMany({
      where: { ...current, workflow: "SUBMITTED", metaId: { not: null }, id: { gt: after } },
      orderBy: { id: "asc" },
      take: 100,
      select: {
        id: true,
        name: true,
        language: true,
        metaId: true,
        updatedAt: true,
      },
    });
    if (!managed.length) break;
    after = managed[managed.length - 1].id;
    for (const item of managed) {
      const remote = byId.get(item.metaId!);
      if (!remote) {
        // Never mark a template deleted if collection wasn't complete or if it was submitted/updated during sync.
        if (!snapshot.complete || item.updatedAt >= snapshot.startedAt) continue;
        // Inspect directly by Meta template ID before soft-deleting.
        const absence = await verifyTemplateAbsent(item.metaId!);
        if (absence === "present") {
          await clearTemplateAbsence(item.metaId!);
          continue;
        }
        if (absence === "uncertain") continue;
        if (absence === "absent") {
          const confirmed = await recordTemplateAbsence(item.metaId!, snapshot.completedAt.getTime());
          if (!confirmed) continue;
        }
        const observedAt = snapshot.completedAt;
        const removed = await prisma.$transaction(async (tx) => {
          const [previous] = await tx.$queryRaw<{ metaStatus: string | null }[]>`
            SELECT "metaStatus" FROM "ManagedTemplate"
            WHERE "wabaId"=${wabaId} AND id=${item.id} AND "metaId"=${item.metaId}
              AND workflow='SUBMITTED' AND "discardedAt" IS NULL
              AND "updatedAt" < ${snapshot.startedAt}
              AND ("lastSyncedAt" IS NULL OR "lastSyncedAt" < ${observedAt})
            FOR UPDATE`;
          if (!previous) return false;
          await tx.managedTemplate.update({
            where: { id: item.id, wabaId },
            data: {
              metaStatus: "DELETED",
              rejection: null,
              discardedAt: observedAt,
              lastSyncedAt: observedAt,
            },
          });
          await tx.templateStatusEvent.create({
            data: { wabaId, templateId: item.id, status: "DELETED", reason: "DELETED_IN_META", source },
          });
          await audit(tx, actorId, "status.DELETED", item.id);
          return true;
        });
        if (removed) {
          changedAny = true;
          await clearTemplateAbsence(item.metaId!);
        }
        continue;
      }

      if (remote.name !== item.name || remote.language !== item.language) continue;
      const status = /^[A-Z_]{1,64}$/.test(remote.status) ? remote.status : "UNKNOWN";
      const deleted = status === "DELETED";
      await clearTemplateAbsence(item.metaId!);
      const reason = deleted ? "DELETED_IN_META" : rejection(remote);
      const observedAt = snapshot.observedAt.get(item.metaId!);
      if (!observedAt) throw Error("Missing template observation time");
      const updated = await prisma.$transaction(async (tx) => {
        // Lock only this linked row, after Graph I/O. Recheck identity and
        // compare with the current status so an overlapping write cannot
        // silently discard a fresher result or append a duplicate event.
        const [previous] = await tx.$queryRaw<
          {
            metaStatus: string | null;
            rejection: string | null;
            effectiveCategory: string | null;
          }[]
        >`
          SELECT "metaStatus", "rejection", "effectiveCategory" FROM "ManagedTemplate"
          WHERE "wabaId"=${wabaId} AND id=${item.id} AND "metaId"=${item.metaId}
            AND name=${remote.name} AND language=${remote.language}
            AND workflow='SUBMITTED' AND "discardedAt" IS NULL
            AND ("lastSyncedAt" IS NULL OR "lastSyncedAt" < ${observedAt})
          FOR UPDATE`;
        if (!previous) return false;
        await tx.managedTemplate.update({
          where: { id: item.id, wabaId },
          data: {
            metaStatus: status,
            rejection: deleted ? null : reason,
            effectiveCategory: remote.category,
            lastSyncedAt: observedAt,
            ...(deleted ? { discardedAt: observedAt } : {}),
          },
        });
        if (
          deleted ||
          previous.metaStatus !== status ||
          previous.rejection !== reason ||
          previous.effectiveCategory !== remote.category
        ) {
          await tx.templateStatusEvent.create({
            data: { wabaId, templateId: item.id, status, reason, source },
          });
          await audit(tx, actorId, "status." + status, item.id);
          return true;
        }
        return false;
      });
      if (updated) changedAny = true;
    }
  }
  if (changedAny) {
    clearTemplateCache();
    await bumpPickerCacheVersion();
  }
  if (actorId) await audit(prisma, actorId, "catalog.sync", wabaId);
  return snapshot.at;
}
