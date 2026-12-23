import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { conflict, notFound } from "../lib/errors.js";
import { wabaId } from "../auth/templatePermissions.js";
import { languages, type Draft } from "../whatsapp/templateValidation.js";

export const current = { wabaId, discardedAt: null };
export const stale = () => conflict("This draft changed or is already submitted. Refresh before continuing.");
export function audit(
  tx: Prisma.TransactionClient,
  actorId: string | null,
  action: string,
  entityId: string,
) {
  return tx.templateAudit.create({ data: { wabaId, actorId, action, entityId } });
}
export function createDraft(actorId: string, data: Draft) {
  return prisma.$transaction(async (tx) => {
    const item = await tx.managedTemplate.create({
      data: {
        ...data,
        header: data.header || null,
        footer: data.footer || null,
        wabaId,
        createdById: actorId,
      },
    });
    await audit(tx, actorId, "draft.created", item.id);
    return item;
  });
}
export function changeDraft(actorId: string, id: string, revision: number, data?: Draft) {
  return prisma.$transaction(async (tx) => {
    const result = await tx.managedTemplate.updateMany({
      where: {
        ...current,
        id,
        revision,
        workflow: { in: ["DRAFT", "SUBMISSION_FAILED"] },
        metaId: null,
        // A legacy code can only be retained on the draft that already has it.
        ...(data && !Object.hasOwn(languages, data.language) ? { language: data.language } : {}),
      },
      data: {
        ...(data
          ? {
              ...data,
              header: data.header === "" ? null : data.header,
              footer: data.footer === "" ? null : data.footer,
            }
          : { discardedAt: new Date() }),
        workflow: "DRAFT",
        revision: { increment: 1 },
      },
    });
    if (!result.count) throw stale();
    await audit(tx, actorId, data ? "draft.updated" : "draft.discarded", id);
    return tx.managedTemplate.findUniqueOrThrow({ where: { id } });
  });
}
export async function setGrant(
  actorId: string,
  userId: string,
  grant: { enabled: boolean; canSubmit: boolean; canEdit: boolean },
) {
  await prisma.$transaction(async (tx) => {
    const user = await tx.user.findFirst({ where: { id: userId, role: "ADMIN", isActive: true } });
    if (!user) throw notFound("Active admin required");
    const { enabled, canEdit, canSubmit } = grant;
    if (enabled) {
      await tx.templatePermission.upsert({
        where: { wabaId_userId: { wabaId, userId } },
        create: { wabaId, userId, canEdit, canSubmit },
        update: { canEdit, canSubmit },
      });
    } else await tx.templatePermission.deleteMany({ where: { wabaId, userId } });
    await audit(
      tx,
      actorId,
      enabled ? "grant." + (canSubmit ? "submit" : canEdit ? "edit" : "view") : "grant.revoked",
      userId,
    );
  });
}
