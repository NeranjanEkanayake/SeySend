import type { Message, MessageType, Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { badRequest } from "../lib/errors.js";
import { getObjectBuffer } from "../lib/storage.js";
import { serializeMessage } from "../lib/serialize.js";
import { outboundQueue } from "../queues/index.js";
import { emitTo, roomsForContact } from "../realtime/emitter.js";
import { sendMessage, uploadMedia, WhatsAppApiError, type OutboundPayload } from "../whatsapp/client.js";
import { classifyMedia, normalizeMimeForWhatsApp } from "../whatsapp/media.js";
import { assertUserHasLineAccess } from "../lib/access.js";
import { resolveLineForSend } from "../lib/waLines.js";
import type { AuthUser } from "../auth/middleware.js";
import { fillTemplateParams, isWindowOpen } from "./conversations.js";
import { onBroadcastMessageResult } from "./broadcasts.js";

export interface UploadedMedia {
  key: string;
  mime: string;
  filename: string;
  size: number;
}

export type ComposeInput =
  | { kind: "text"; body: string }
  | { kind: "media"; media: UploadedMedia; caption?: string }
  | { kind: "template"; name: string; language: string; params?: string[] };

/** Fields shared by direct messages and broadcasts, derived from what the user composed. */
export function composeToMessageFields(input: ComposeInput) {
  switch (input.kind) {
    case "text":
      return { type: "TEXT" as MessageType, body: input.body };
    case "media": {
      const type = classifyMedia(input.media.mime, input.media.size);
      return {
        type: type as MessageType,
        body: type === "AUDIO" ? null : input.caption || null,
        mediaKey: input.media.key,
        mediaMime: normalizeMimeForWhatsApp(input.media.mime),
        mediaFilename: input.media.filename,
        mediaSize: input.media.size,
      };
    }
    case "template":
      return {
        type: "TEMPLATE" as MessageType,
        body: `[Template: ${input.name}]`,
        templateName: input.name,
        templateLanguage: input.language,
      };
  }
}

const withSender = { sentBy: { select: { id: true, name: true } } } as const;

/** 1:1 message from the app to a single contact. */
export async function queueDirectMessage(
  user: AuthUser,
  conversation: {
    id: string;
    waPhoneNumberId: string;
    lastInboundAt: Date | null;
    contact: { id: string; name: string | null; optedOutAt: Date | null };
  },
  input: ComposeInput,
  groupId?: string,
) {
  await assertUserHasLineAccess(user, conversation.waPhoneNumberId);
  await resolveLineForSend(conversation.waPhoneNumberId);
  if (conversation.contact.optedOutAt) throw badRequest("This contact has opted out of messages");
  // Recheck immediately before queueing — only inbound messages open the Meta customer service window.
  if (input.kind !== "template" && !isWindowOpen(conversation.lastInboundAt)) {
    throw badRequest(
      "The 24-hour reply window is closed for this contact. Send an approved utility template instead.",
    );
  }

  const fields = composeToMessageFields(input);
  const templateParams =
    input.kind === "template" ? fillTemplateParams(input.params, conversation.contact.name) : undefined;

  const message = await prisma.message.create({
    data: {
      ...fields,
      templateParams,
      conversationId: conversation.id,
      direction: "OUTBOUND",
      status: "QUEUED",
      sentById: user.id,
      groupId,
    },
    include: withSender,
  });
  await prisma.conversation.update({
    where: { id: conversation.id },
    data: { lastMessageAt: message.createdAt },
  });
  await outboundQueue.add("send", { messageId: message.id }, { jobId: message.id });

  emitTo(
    await roomsForContact(conversation.contact.id, conversation.waPhoneNumberId),
    "message:new",
    serializeMessage(message),
  );
  return message;
}

async function ensureWaMediaId(
  message: Message & { broadcast: { waMediaId: string | null } | null },
  phoneNumberId: string,
) {
  if (message.waMediaId) return message.waMediaId;
  if (message.broadcast?.waMediaId) return message.broadcast.waMediaId;
  if (!message.mediaKey) throw new Error("Media message without media");
  const buffer = await getObjectBuffer(message.mediaKey);
  const waMediaId = await uploadMedia(buffer, message.mediaMime!, message.mediaFilename ?? "file", phoneNumberId);
  await prisma.message.update({ where: { id: message.id }, data: { waMediaId } });
  return waMediaId;
}

async function buildPayload(
  message: Message & { broadcast: { waMediaId: string | null } | null },
  phoneNumberId: string,
): Promise<OutboundPayload> {
  switch (message.type) {
    case "TEXT":
      return { type: "text", text: message.body ?? "" };
    case "TEMPLATE":
      return {
        type: "template",
        name: message.templateName!,
        language: message.templateLanguage ?? "en_US",
        bodyParams: (message.templateParams as string[] | null) ?? undefined,
      };
    case "IMAGE":
    case "VIDEO":
      return {
        type: message.type === "IMAGE" ? "image" : "video",
        mediaId: await ensureWaMediaId(message, phoneNumberId),
        caption: message.body ?? undefined,
      };
    case "AUDIO":
      return { type: "audio", mediaId: await ensureWaMediaId(message, phoneNumberId) };
    case "DOCUMENT":
      return {
        type: "document",
        mediaId: await ensureWaMediaId(message, phoneNumberId),
        filename: message.mediaFilename ?? undefined,
        caption: message.body ?? undefined,
      };
    default:
      throw new Error(`Unsupported outbound type ${message.type}`);
  }
}

async function updateAndEmit(id: string, data: Prisma.MessageUpdateInput) {
  const message = await prisma.message.update({
    where: { id },
    data,
    include: { ...withSender, conversation: { select: { contactId: true, waPhoneNumberId: true } } },
  });
  emitTo(
    await roomsForContact(message.conversation.contactId, message.conversation.waPhoneNumberId),
    "message:update",
    serializeMessage(message),
  );
  return message;
}

/** Worker: delivers one queued message to the Cloud API. Throws to let BullMQ retry transient errors. */
export async function processOutbound(messageId: string): Promise<void> {
  const message = await prisma.message.findUnique({
    where: { id: messageId },
    include: { conversation: { include: { contact: true } }, broadcast: { select: { waMediaId: true } } },
  });
  if (!message || message.status !== "QUEUED") return;

  const phoneNumberId = message.conversation.waPhoneNumberId;
  try {
    const payload = await buildPayload(message, phoneNumberId);
    const waMessageId = await sendMessage(message.conversation.contact.phone, payload, phoneNumberId);
    await updateAndEmit(message.id, { status: "SENT", waMessageId });
    if (message.broadcastId) await onBroadcastMessageResult(message.broadcastId, "sent");
  } catch (err) {
    if (err instanceof WhatsAppApiError && !err.retryable) {
      await markOutboundFailed(message.id, err);
      return;
    }
    // Non-retryable line unavailability errors (disabled/disconnected/unconfigured line)
    if (err && typeof err === "object" && "status" in err && Number((err as { status: number }).status) < 500) {
      await markOutboundFailed(message.id, err);
      return;
    }
    throw err;
  }
}

export async function markOutboundFailed(messageId: string, err: unknown): Promise<void> {
  const message = await prisma.message.findUnique({ where: { id: messageId } });
  if (!message || message.status !== "QUEUED") return;
  const code = err instanceof WhatsAppApiError ? String(err.code ?? err.httpStatus) : undefined;
  const text = err instanceof Error ? err.message : "Send failed";
  logger.warn({ messageId, code, text }, "Outbound message failed");
  await updateAndEmit(messageId, { status: "FAILED", errorCode: code, errorMessage: text.slice(0, 500) });
  if (message.broadcastId) await onBroadcastMessageResult(message.broadcastId, "failed");
}
