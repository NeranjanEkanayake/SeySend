import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { forbidden, notFound } from "../lib/errors.js";
import { audit } from "../lib/audit.js";
import {
  allowedWaPhoneNumberIds,
  contactScope,
  contactScopeForStaffId,
  conversationScope,
  ungroupedContact,
  getAccessibleConversation,
  resolveQueryPhoneIds,
  resolveRequiredPhoneId,
  withWaPhoneFilter,
} from "../lib/access.js";
import { serializeConversation, serializeMessage } from "../lib/serialize.js";
import { contactAudience, emitTo } from "../realtime/emitter.js";
import { currentUser, isOwner, requireAuth } from "../auth/middleware.js";
import { getOrCreateConversation } from "../services/conversations.js";
import { queueDirectMessage } from "../services/outbound.js";
import { markAsRead } from "../whatsapp/client.js";
import { phoneSearchNeedles } from "../lib/phone.js";
import { toComposeInput } from "./compose.js";

export const conversationsRouter = Router();
conversationsRouter.use(requireAuth);

const sender = { sentBy: { select: { id: true, name: true } } } as const;

conversationsRouter.get("/", async (req, res) => {
  const user = currentUser(req);
  const { search, unreadOnly, before, staffId, phoneNumberId } = z
    .object({
      search: z.string().trim().optional(),
      unreadOnly: z.string().optional().transform((v) => v === "true" || v === "1"),
      before: z.coerce.date().optional(),
      /** Owners only: show chats in a staff member's scope (saved contacts + their groups). */
      staffId: z.string().optional(),
      /** Filter inbox to a specific authorized WhatsApp business phoneNumberId. */
      phoneNumberId: z.string().trim().optional(),
    })
    .parse(req.query);

  if (staffId && !isOwner(user)) throw forbidden("Only the owner can oversee staff chats");
  if (staffId) {
    const staff = await prisma.user.findFirst({
      where: { id: staffId, role: "STAFF", isActive: true, offboardedAt: null },
      select: { id: true },
    });
    if (!staff) throw notFound("Staff member not found");
  }

  const phoneIds = await resolveQueryPhoneIds(user, phoneNumberId || undefined, {
    singleDefault: false,
  });
  if (phoneIds !== null && phoneIds.length === 0) {
    res.json({ conversations: [] });
    return;
  }

  const phoneMatches = search ? phoneSearchNeedles(search).map((digits) => ({ phone: { contains: digits } })) : [];
  const baseScope: Prisma.ConversationWhereInput = staffId
    ? { contact: contactScopeForStaffId(staffId, phoneIds) }
    : conversationScope(user, phoneIds);

  const searchContact: Prisma.ContactWhereInput | undefined = search
    ? {
        OR: [
          ...phoneMatches,
          { name: { contains: search, mode: "insensitive" as const } },
          { waProfileName: { contains: search, mode: "insensitive" as const } },
        ],
      }
    : undefined;

  const singleLineId = phoneIds?.length === 1 ? phoneIds[0] : undefined;

  // Inbox is for 1:1 chats that are not tied to a group on this line. Group-member traffic lives under Groups.
  const where: Prisma.ConversationWhereInput = withWaPhoneFilter(
    {
      ...baseScope,
      lastMessageAt: before ? { lt: before } : { not: null },
      ...(unreadOnly ? { unreadCount: { gt: 0 } } : {}),
      contact: {
        AND: [
          ...(baseScope.contact ? [baseScope.contact] : []),
          ungroupedContact(singleLineId),
          ...(searchContact ? [searchContact] : []),
        ],
      },
    },
    phoneIds,
  );

  const conversations = await prisma.conversation.findMany({
    where,
    orderBy: { lastMessageAt: "desc" },
    take: 50,
    include: { contact: true, messages: { orderBy: { createdAt: "desc" }, take: 1, include: sender } },
  });
  res.json({ conversations: conversations.map(serializeConversation) });
});

/** Opens (or creates) the 1:1 thread for a saved contact on an authorized WhatsApp number. */
conversationsRouter.post("/start", async (req, res) => {
  const user = currentUser(req);
  const { contactId, phoneNumberId } = z
    .object({ contactId: z.string().min(1), phoneNumberId: z.string().trim().optional() })
    .parse(req.body);
  const targetPhoneId = await resolveRequiredPhoneId(user, phoneNumberId);
  const allowed = await allowedWaPhoneNumberIds(user);
  const contact = await prisma.contact.findFirst({
    where: { id: contactId, ...contactScope(user, allowed) },
  });
  if (!contact) throw notFound("Contact not found");
  const conversation = await getOrCreateConversation(contact.id, targetPhoneId);
  res.json({ conversation: serializeConversation(conversation) });
});

conversationsRouter.get("/:id", async (req, res) => {
  const conversation = await getAccessibleConversation(currentUser(req), req.params.id);
  const groups = await prisma.group.findMany({
    where: {
      archivedAt: null,
      OR: [{ waPhoneNumberId: conversation.waPhoneNumberId }, { waPhoneNumberId: null }],
      members: { some: { contactId: conversation.contactId, archivedAt: null } },
    },
    select: { id: true, name: true },
  });
  res.json({ conversation: serializeConversation(conversation), groups });
});

conversationsRouter.get("/:id/messages", async (req, res) => {
  const conversation = await getAccessibleConversation(currentUser(req), req.params.id);
  const { before, limit } = z
    .object({
      before: z.coerce.date().optional(),
      limit: z.coerce.number().min(1).max(200).default(50),
    })
    .parse(req.query);

  const messages = await prisma.message.findMany({
    where: { conversationId: conversation.id, ...(before ? { createdAt: { lt: before } } : {}) },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: sender,
  });
  res.json({ messages: messages.reverse().map(serializeMessage), hasMore: messages.length === limit });
});

conversationsRouter.post("/:id/messages", async (req, res) => {
  const user = currentUser(req);
  const conversation = await getAccessibleConversation(user, req.params.id);
  const { groupId } = z.object({ groupId: z.string().optional() }).parse(req.body);
  const input = toComposeInput(user.id, req.body);

  const message = await queueDirectMessage(user, conversation, input, groupId);
  await audit(req, "message.sent", { type: "conversation", id: conversation.id }, { kind: input.kind, messageId: message.id });
  res.status(202).json({ message: serializeMessage(message) });
});

conversationsRouter.post("/:id/read", async (req, res) => {
  const conversation = await getAccessibleConversation(currentUser(req), req.params.id);
  const updated = await prisma.conversation.update({
    where: { id: conversation.id },
    data: { unreadCount: 0 },
    include: {
      contact: true,
      messages: { orderBy: { createdAt: "desc" }, take: 1, include: { sentBy: { select: { id: true, name: true } } } },
    },
  });

  // Push unread=0 so desktop/mobile badges clear immediately (not only on next poll).
  const audience = await contactAudience(updated.contactId, updated.waPhoneNumberId);
  emitTo(audience.rooms, "conversation:update", {
    ...serializeConversation(updated),
    sharedInbox: audience.sharedInbox,
  });

  const lastInbound = await prisma.message.findFirst({
    where: { conversationId: conversation.id, direction: "INBOUND", waMessageId: { not: null } },
    orderBy: { createdAt: "desc" },
  });
  if (lastInbound?.waMessageId) {
    markAsRead(lastInbound.waMessageId, conversation.waPhoneNumberId).catch((err) =>
      logger.warn({ err }, "markAsRead failed"),
    );
  }
  res.status(204).end();
});
