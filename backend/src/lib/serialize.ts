import type { Broadcast, Contact, Conversation, Message, User } from "@prisma/client";
import { config } from "../config.js";
import { signMediaToken } from "../auth/tokens.js";

type MessageWithSender = Message & { sentBy?: Pick<User, "id" | "name"> | null };

export function mediaUrl(kind: "message" | "broadcast", id: string): string {
  return `${config.PUBLIC_API_URL}/api/media/${kind}/${id}?token=${signMediaToken(id, kind)}`;
}

export function serializeMessage(m: MessageWithSender) {
  return {
    id: m.id,
    conversationId: m.conversationId,
    direction: m.direction,
    type: m.type,
    body: m.body,
    templateName: m.templateName,
    media: m.mediaKey
      ? {
          url: mediaUrl("message", m.id),
          mime: m.mediaMime,
          filename: m.mediaFilename,
          size: m.mediaSize,
        }
      : null,
    status: m.status,
    errorCode: m.errorCode,
    errorMessage: m.errorMessage,
    sentBy: m.sentBy ? { id: m.sentBy.id, name: m.sentBy.name } : null,
    broadcastId: m.broadcastId,
    groupId: m.groupId,
    createdAt: m.createdAt,
  };
}

export function serializeConversation(
  c: Conversation & { contact: Contact; messages?: MessageWithSender[] },
) {
  const windowOpen = !!c.lastInboundAt && Date.now() - c.lastInboundAt.getTime() < 24 * 3600_000;
  const windowExpiresAt = c.lastInboundAt
    ? new Date(c.lastInboundAt.getTime() + 24 * 3600_000).toISOString()
    : null;
  return {
    id: c.id,
    waPhoneNumberId: c.waPhoneNumberId,
    contact: {
      id: c.contact.id,
      phone: c.contact.phone,
      name: c.contact.name ?? c.contact.waProfileName,
      optedOut: !!c.contact.optedOutAt,
    },
    lastMessageAt: c.lastMessageAt,
    lastInboundAt: c.lastInboundAt,
    unreadCount: c.unreadCount,
    windowOpen,
    windowExpiresAt,
    lastMessage: c.messages?.[0] ? serializeMessage(c.messages[0]) : null,
  };
}

export function serializeBroadcast(b: Broadcast & { createdBy?: Pick<User, "id" | "name"> }) {
  return {
    id: b.id,
    groupId: b.groupId,
    waPhoneNumberId: b.waPhoneNumberId ?? null,
    type: b.type,
    body: b.body,
    templateName: b.templateName,
    media: b.mediaKey
      ? { url: mediaUrl("broadcast", b.id), mime: b.mediaMime, filename: b.mediaFilename }
      : null,
    status: b.status,
    totalRecipients: b.totalRecipients,
    sentCount: b.sentCount,
    failedCount: b.failedCount,
    skippedCount: b.skippedCount,
    createdBy: b.createdBy ? { id: b.createdBy.id, name: b.createdBy.name } : null,
    createdAt: b.createdAt,
    completedAt: b.completedAt,
  };
}
