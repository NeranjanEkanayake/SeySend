import { prisma } from "../lib/prisma.js";
import { badRequest } from "../lib/errors.js";
import { getObjectBuffer } from "../lib/storage.js";
import { serializeBroadcast } from "../lib/serialize.js";
import { broadcastQueue, outboundQueue, type BroadcastAudience } from "../queues/index.js";
import { emitTo, MANAGERS_ROOM, userRoom } from "../realtime/emitter.js";
import { uploadMedia } from "../whatsapp/client.js";
import type { AuthUser } from "../auth/middleware.js";
import {
  activePhoneNumberId,
  fillTemplateParams,
  getOrCreateConversation,
  isWindowOpen,
} from "./conversations.js";
import { composeToMessageFields, type ComposeInput } from "./outbound.js";

const CHUNK = 500;

export type BroadcastAudiencePreview = {
  total: number;
  optedOut: number;
  windowOpen: number;
  windowExpired: number;
  unknown: number;
  freeFormEligible: number;
  templateRequired: number;
  cannotMessage: number;
  /** Estimate only — Meta rates vary by market; not a billing guarantee. */
  estimatedChargeableNote: string;
};

/** Counts active members by Meta customer-service window state (does not send). */
export async function getBroadcastAudiencePreview(groupId: string): Promise<BroadcastAudiencePreview> {
  const members = await prisma.groupMember.findMany({
    where: { groupId, archivedAt: null },
    select: { contactId: true, contact: { select: { optedOutAt: true } } },
  });
  const contactIds = members.map((m) => m.contactId);
  const conversations =
    contactIds.length === 0
      ? []
      : await prisma.conversation.findMany({
          where: { contactId: { in: contactIds }, waPhoneNumberId: activePhoneNumberId() },
          select: { contactId: true, lastInboundAt: true },
        });
  const inboundByContact = new Map(conversations.map((c) => [c.contactId, c.lastInboundAt]));

  let optedOut = 0;
  let windowOpen = 0;
  let windowExpired = 0;
  let unknown = 0;

  for (const m of members) {
    if (m.contact.optedOutAt) {
      optedOut++;
      continue;
    }
    const lastInbound = inboundByContact.get(m.contactId);
    if (!lastInbound) {
      // No conversation / never inbound — treat as closed (unknown for display).
      unknown++;
      continue;
    }
    if (isWindowOpen(lastInbound)) windowOpen++;
    else windowExpired++;
  }

  const templateRequired = windowExpired + unknown;
  return {
    total: members.length,
    optedOut,
    windowOpen,
    windowExpired,
    unknown,
    freeFormEligible: windowOpen,
    templateRequired,
    cannotMessage: optedOut,
    estimatedChargeableNote:
      "Estimates only. Service (free-form) messages may be charged after Meta's monthly free allowance; utility templates are charged per delivery by market. Free-entry ad pricing does not allow free-form outside the 24h window.",
  };
}

export async function emitBroadcast(broadcastId: string): Promise<void> {
  const b = await prisma.broadcast.findUnique({
    where: { id: broadcastId },
    include: { createdBy: { select: { id: true, name: true } }, group: { select: { createdById: true } } },
  });
  if (!b) return;
  emitTo([MANAGERS_ROOM, userRoom(b.group.createdById), userRoom(b.createdById)], "broadcast:update", serializeBroadcast(b));
}

export async function createBroadcast(
  user: AuthUser,
  groupId: string,
  input: ComposeInput,
  options?: { audience?: BroadcastAudience },
) {
  const memberCount = await prisma.groupMember.count({ where: { groupId, archivedAt: null } });
  if (memberCount === 0) throw badRequest("This group has no active members");

  // Free-form is always window-filtered at send time. Templates may target only closed windows to cut cost.
  const audience: BroadcastAudience =
    input.kind === "template" ? (options?.audience ?? "all") : "all";
  if (audience === "outside_window" && input.kind !== "template") {
    throw badRequest("outside_window audience is only valid for template sends");
  }

  const fields = composeToMessageFields(input);
  const broadcast = await prisma.broadcast.create({
    data: {
      ...fields,
      templateParams: input.kind === "template" ? input.params ?? [] : undefined,
      groupId,
      createdById: user.id,
      status: "QUEUED",
      totalRecipients: memberCount,
    },
    include: { createdBy: { select: { id: true, name: true } } },
  });
  await broadcastQueue.add(
    "fanout",
    { broadcastId: broadcast.id, audience },
    { jobId: broadcast.id },
  );
  await emitBroadcast(broadcast.id);
  return broadcast;
}

/**
 * Worker: expands a group broadcast into one private WhatsApp message per member.
 * Safe to retry: contacts that already have a message for this broadcast are skipped.
 */
export async function processBroadcast(
  broadcastId: string,
  audience: BroadcastAudience = "all",
): Promise<void> {
  let broadcast = await prisma.broadcast.findUnique({ where: { id: broadcastId } });
  if (!broadcast || broadcast.status === "COMPLETED") return;

  const members = await prisma.groupMember.findMany({
    where: { groupId: broadcast.groupId, archivedAt: null },
    include: { contact: true },
  });
  broadcast = await prisma.broadcast.update({
    where: { id: broadcastId },
    data: { status: "PROCESSING", totalRecipients: members.length },
  });
  await emitBroadcast(broadcastId);

  if (broadcast.mediaKey && !broadcast.waMediaId) {
    const buffer = await getObjectBuffer(broadcast.mediaKey);
    const waMediaId = await uploadMedia(buffer, broadcast.mediaMime!, broadcast.mediaFilename ?? "file");
    broadcast = await prisma.broadcast.update({ where: { id: broadcastId }, data: { waMediaId } });
  }

  const alreadyDone = new Set(
    (
      await prisma.message.findMany({
        where: { broadcastId },
        select: { conversation: { select: { contactId: true } } },
      })
    ).map((m) => m.conversation.contactId),
  );

  const onlyOutsideWindow = audience === "outside_window" && broadcast.type === "TEMPLATE";

  for (let i = 0; i < members.length; i += CHUNK) {
    const jobs: { name: string; data: { messageId: string }; opts: { jobId: string } }[] = [];
    let skipped = 0;

    for (const { contact } of members.slice(i, i + CHUNK)) {
      if (alreadyDone.has(contact.id)) continue;
      const conversation = await getOrCreateConversation(contact.id);

      let skipReason: string | null = null;
      if (contact.optedOutAt) skipReason = "Contact opted out";
      else if (broadcast.type !== "TEMPLATE" && !isWindowOpen(conversation.lastInboundAt)) {
        skipReason = "Outside the 24-hour reply window. Use an approved utility template to reach this contact.";
      } else if (onlyOutsideWindow && isWindowOpen(conversation.lastInboundAt)) {
        skipReason = "Open 24-hour window — skipped to avoid a template charge (free-form still available).";
      }

      const message = await prisma.message.create({
        data: {
          conversationId: conversation.id,
          direction: "OUTBOUND",
          type: broadcast.type,
          body: broadcast.body,
          mediaKey: broadcast.mediaKey,
          mediaMime: broadcast.mediaMime,
          mediaFilename: broadcast.mediaFilename,
          mediaSize: broadcast.mediaSize,
          waMediaId: broadcast.waMediaId,
          templateName: broadcast.templateName,
          templateLanguage: broadcast.templateLanguage,
          templateParams:
            broadcast.type === "TEMPLATE"
              ? fillTemplateParams(broadcast.templateParams as string[] | undefined, contact.name ?? contact.waProfileName)
              : undefined,
          status: skipReason ? "SKIPPED" : "QUEUED",
          errorMessage: skipReason,
          sentById: broadcast.createdById,
          broadcastId,
          groupId: broadcast.groupId,
        },
      });
      await prisma.conversation.update({
        where: { id: conversation.id },
        data: { lastMessageAt: message.createdAt },
      });

      if (skipReason) skipped++;
      else jobs.push({ name: "send", data: { messageId: message.id }, opts: { jobId: message.id } });
    }

    if (jobs.length) await outboundQueue.addBulk(jobs);
    if (skipped) {
      await prisma.broadcast.update({ where: { id: broadcastId }, data: { skippedCount: { increment: skipped } } });
    }
    await emitBroadcast(broadcastId);
  }

  await completeIfDone(broadcastId);
}

async function completeIfDone(broadcastId: string): Promise<void> {
  const updated = await prisma.$executeRaw`
    UPDATE "Broadcast"
    SET "status" = 'COMPLETED', "completedAt" = NOW()
    WHERE "id" = ${broadcastId}
      AND "status" = 'PROCESSING'
      AND "sentCount" + "failedCount" + "skippedCount" >= "totalRecipients"`;
  if (updated) await emitBroadcast(broadcastId);
}

export async function onBroadcastMessageResult(broadcastId: string, result: "sent" | "failed") {
  const b = await prisma.broadcast.update({
    where: { id: broadcastId },
    data: result === "sent" ? { sentCount: { increment: 1 } } : { failedCount: { increment: 1 } },
  });
  // Throttle progress events so large broadcasts don't flood connected clients.
  if ((b.sentCount + b.failedCount) % 25 === 0) await emitBroadcast(broadcastId);
  await completeIfDone(broadcastId);
}

/** A message the API accepted later failed delivery (reported by webhook). */
export async function onBroadcastDeliveryFailed(broadcastId: string) {
  await prisma.broadcast.update({
    where: { id: broadcastId },
    data: { sentCount: { decrement: 1 }, failedCount: { increment: 1 } },
  });
  await emitBroadcast(broadcastId);
}
