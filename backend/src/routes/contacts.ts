import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { audit } from "../lib/audit.js";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
import { normalizePhone, phoneSearchNeedles } from "../lib/phone.js";
import {
  allowedWaPhoneNumberIds,
  contactScope,
  contactScopeForStaffId,
  resolveQueryPhoneIds,
  resolveRequiredPhoneId,
} from "../lib/access.js";
import { currentUser, isManager, isOwner, requireAuth } from "../auth/middleware.js";
import { activePhoneNumberId, getOrCreateConversation } from "../services/conversations.js";
import { serializeConversation } from "../lib/serialize.js";

export const contactsRouter = Router();
contactsRouter.use(requireAuth);

function serializeContact(c: {
  id: string;
  phone: string;
  name: string | null;
  waProfileName: string | null;
  optedOutAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  conversations?: { id: string }[];
  conversationId?: string | null;
}) {
  return {
    id: c.id,
    phone: c.phone,
    name: c.name ?? c.waProfileName,
    optedOut: !!c.optedOutAt,
    conversationId: c.conversationId ?? c.conversations?.[0]?.id ?? null,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

/** Owner oversee: only active STAFF accounts. */
async function resolveOverseeStaffId(user: ReturnType<typeof currentUser>, staffId?: string) {
  if (!staffId) return undefined;
  if (!isOwner(user)) throw forbidden("Only the owner can oversee staff contacts");
  const staff = await prisma.user.findFirst({
    where: { id: staffId, role: "STAFF", isActive: true },
    select: { id: true },
  });
  if (!staff) throw notFound("Staff member not found");
  return staff.id;
}

function buildContactSearch(search: string | undefined): Prisma.ContactWhereInput | undefined {
  if (!search) return undefined;
  const trimmed = search.trim();
  if (trimmed.length < 2) return undefined;

  const digits = trimmed.replace(/\D/g, "");
  const phoneMatches = phoneSearchNeedles(trimmed).map((d) =>
    // Prefer prefix match when the query looks like a phone — uses the unique phone index better than %contains%.
    digits.length >= 3 && /^\+?[\d\s()-]+$/.test(trimmed)
      ? { phone: { startsWith: d } }
      : { phone: { contains: d } },
  );

  return {
    OR: [
      ...phoneMatches,
      { name: { contains: trimmed, mode: "insensitive" as const } },
      { waProfileName: { contains: trimmed, mode: "insensitive" as const } },
    ],
  };
}

/**
 * Saved contacts directory — paginated.
 * Count runs only on the first page (skip=0) so load-more stays fast at 10k–50k contacts.
 */
contactsRouter.get("/", async (req, res) => {
  const user = currentUser(req);
  const { search, limit, skip, staffId, phoneNumberId } = z
    .object({
      search: z.string().trim().optional(),
      limit: z.coerce.number().min(1).max(100).default(50),
      skip: z.coerce.number().min(0).default(0),
      staffId: z.string().optional(),
      phoneNumberId: z.string().trim().optional(),
    })
    .parse(req.query);

  const overseeId = await resolveOverseeStaffId(user, staffId);
  const phoneIds = await resolveQueryPhoneIds(user, phoneNumberId || undefined);
  if (phoneIds !== null && phoneIds.length === 0) {
    res.json({ contacts: [], total: 0, skip, limit, hasMore: false });
    return;
  }

  const trimmedSearch = search?.trim() ?? "";
  // Single-character contains scans are very expensive at 10k–50k rows — require 2+ chars.
  if (trimmedSearch.length === 1) {
    res.json({ contacts: [], total: 0, skip, limit, hasMore: false });
    return;
  }
  const searchWhere = buildContactSearch(trimmedSearch || undefined);
  const where: Prisma.ContactWhereInput = {
    ...(overseeId ? contactScopeForStaffId(overseeId, phoneIds) : contactScope(user, phoneIds)),
    ...(searchWhere ? { AND: [searchWhere] } : {}),
  };

  const phoneId = phoneIds?.length === 1 ? phoneIds[0] : activePhoneNumberId();

  // Page first (cheap), then attach conversation ids in one query — avoids per-row nested includes.
  const contacts = await prisma.contact.findMany({
    where,
    orderBy: [{ name: "asc" }, { phone: "asc" }],
    skip,
    take: limit,
    select: {
      id: true,
      phone: true,
      name: true,
      waProfileName: true,
      optedOutAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  const ids = contacts.map((c) => c.id);
  const conversations =
    ids.length === 0
      ? []
      : await prisma.conversation.findMany({
          where: { contactId: { in: ids }, waPhoneNumberId: phoneId },
          select: { id: true, contactId: true },
        });
  const convByContact = new Map(conversations.map((c) => [c.contactId, c.id]));

  // Full count only on first page. Later pages reuse the client's total (avoids multi-second recount at 50k).
  let total: number | undefined;
  if (skip === 0) {
    total = await prisma.contact.count({ where });
  }

  const page = contacts.map((c) =>
    serializeContact({ ...c, conversationId: convByContact.get(c.id) ?? null }),
  );

  res.json({
    contacts: page,
    ...(total !== undefined ? { total } : {}),
    skip,
    limit,
    hasMore: contacts.length === limit,
  });
});

/**
 * Save a contact (create or update name) and open the 1:1 chat.
 * Does not require adding the person to a group first.
 */
contactsRouter.post("/start", async (req, res) => {
  const user = currentUser(req);
  const input = z
    .object({
      phone: z.string().min(3).max(32),
      name: z.string().trim().max(100).optional(),
      phoneNumberId: z.string().trim().optional(),
    })
    .parse(req.body);

  const targetPhoneId = await resolveRequiredPhoneId(user, input.phoneNumberId);
  const phone = normalizePhone(input.phone);
  if (!phone) throw badRequest("Invalid phone number. Include country code (e.g. +94771234567).");

  const name = input.name?.trim() || null;
  let contact = await prisma.contact.findUnique({ where: { phone } });

  if (!contact) {
    contact = await prisma.contact.create({
      data: { phone, name, createdById: user.id },
    });
    await audit(req, "contact.created", { type: "contact", id: contact.id }, { phone, name });
  } else {
    const existingConv = await prisma.conversation.findUnique({
      where: { contactId_waPhoneNumberId: { contactId: contact.id, waPhoneNumberId: targetPhoneId } },
      select: { id: true },
    });
    const accessible = await prisma.contact.findFirst({
      where: { id: contact.id, ...contactScope(user, [targetPhoneId]) },
      include: {
        conversations: {
          where: { waPhoneNumberId: targetPhoneId },
          select: { id: true },
          take: 1,
        },
      },
    });

    if (accessible && existingConv) {
      const label = accessible.name ?? accessible.waProfileName ?? phone;
      throw conflict(`This number is already saved as ${label}.`, {
        code: "CONTACT_EXISTS",
        contact: serializeContact(accessible),
      });
    }

    if (name && !contact.name) {
      contact = await prisma.contact.update({
        where: { id: contact.id },
        data: { name },
      });
    }
  }

  const conversation = await getOrCreateConversation(contact.id, targetPhoneId);
  await audit(req, "conversation.started", { type: "conversation", id: conversation.id }, {
    contactId: contact.id,
    waPhoneNumberId: targetPhoneId,
  });

  res.json({
    contact: serializeContact({ ...contact, conversations: [{ id: conversation.id }] }),
    conversation: serializeConversation(conversation),
  });
});

contactsRouter.patch("/:id", async (req, res) => {
  const user = currentUser(req);
  const { name } = z.object({ name: z.string().trim().max(100) }).parse(req.body);
  const allowed = await allowedWaPhoneNumberIds(user);
  const contact = await prisma.contact.findFirst({
    where: { id: req.params.id, ...contactScope(user, allowed) },
  });
  if (!contact) throw notFound("Contact not found");

  const nextName = name.trim() || null;
  const updated = await prisma.contact.update({
    where: { id: contact.id },
    data: { name: nextName },
    include: {
      conversations: {
        where: allowed ? { waPhoneNumberId: { in: allowed } } : undefined,
        select: { id: true },
        take: 1,
      },
    },
  });
  await audit(req, "contact.updated", { type: "contact", id: contact.id }, { name: nextName });
  res.json({ contact: serializeContact(updated) });
});

/** Owners and admins only. Cascades the 1:1 thread, messages, and group memberships. */
contactsRouter.delete("/:id", async (req, res) => {
  const user = currentUser(req);
  if (!isManager(user)) throw forbidden("Only owners and admins can delete contacts");
  const contact = await prisma.contact.findUnique({ where: { id: req.params.id } });
  if (!contact) throw notFound("Contact not found");
  await prisma.contact.delete({ where: { id: contact.id } });
  await audit(req, "contact.deleted", { type: "contact", id: contact.id }, {
    phone: contact.phone,
    name: contact.name,
  });
  res.status(204).end();
});
