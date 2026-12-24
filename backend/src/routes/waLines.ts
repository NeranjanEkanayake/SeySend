import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { badRequest, forbidden, notFound } from "../lib/errors.js";
import { audit } from "../lib/audit.js";
import { currentUser, isOwner, requireAuth, requireRole } from "../auth/middleware.js";
import { allowedWaPhoneNumberIds, groupScope, ungroupedContact } from "../lib/access.js";
import {
  assertActiveWaLineLimit,
  ensureConfiguredWaLine,
  packageLimitsSummary,
  serializeWaLine,
} from "../lib/waLines.js";
import { disconnectUser } from "../realtime/emitter.js";

export const waLinesRouter = Router();
waLinesRouter.use(requireAuth);

const phoneNumberIdSchema = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "Invalid Meta phone number ID");

const wabaIdSchema = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "Invalid WABA ID")
  .nullable()
  .optional();

/**
 * Authorized WhatsApp numbers for the current user, including per-line unread counts.
 * Used by the Inbox/Header/Mobile Number Switcher.
 */
waLinesRouter.get("/mine", async (req, res) => {
  const user = currentUser(req);
  await ensureConfiguredWaLine();
  const allowed = await allowedWaPhoneNumberIds(user);

  const lines = await prisma.waPhoneLine.findMany({
    where: {
      isActive: true,
      ...(allowed !== null ? { phoneNumberId: { in: allowed } } : {}),
    },
    orderBy: [{ createdAt: "asc" }, { displayPhone: "asc" }],
  });

  if (lines.length === 0) {
    res.json({ lines: [] });
    return;
  }

  const phoneIds = lines.map((l) => l.phoneNumberId);
  const unreadConvs = await prisma.conversation.findMany({
    where: {
      waPhoneNumberId: { in: phoneIds },
      unreadCount: { gt: 0 },
    },
    select: {
      waPhoneNumberId: true,
      unreadCount: true,
      contactId: true,
      contact: {
        select: {
          memberships: {
            where: { archivedAt: null, group: { archivedAt: null } },
            select: { groupId: true, group: { select: { waPhoneNumberId: true } } },
          },
        },
      },
    },
  });

  // Load accessible group IDs for non-owners so group unread counts respect group restrictions.
  const accessibleGroups = isOwner(user)
    ? null
    : new Set(
        (
          await prisma.group.findMany({
            where: { archivedAt: null, ...groupScope(user, phoneIds) },
            select: { id: true },
          })
        ).map((g) => g.id),
      );

  const unreadByLine = new Map<string, { inboxUnread: number; groupsUnread: number }>();
  for (const pid of phoneIds) unreadByLine.set(pid, { inboxUnread: 0, groupsUnread: 0 });

  for (const c of unreadConvs) {
    const bucket = unreadByLine.get(c.waPhoneNumberId);
    if (!bucket) continue;
    const lineGroups = c.contact.memberships.filter(
      (m) => !m.group.waPhoneNumberId || m.group.waPhoneNumberId === c.waPhoneNumberId,
    );
    if (lineGroups.length === 0) {
      // Ungrouped shared inbox chat on this line
      bucket.inboxUnread += c.unreadCount;
    } else if (
      accessibleGroups === null ||
      lineGroups.some((m) => accessibleGroups.has(m.groupId))
    ) {
      bucket.groupsUnread += c.unreadCount;
    }
  }

  // Also ensure ungroupedContact helper stays referenced cleanly
  void ungroupedContact;

  res.json({
    lines: lines.map((line) => {
      const counts = unreadByLine.get(line.phoneNumberId) ?? { inboxUnread: 0, groupsUnread: 0 };
      return {
        ...serializeWaLine(line),
        inboxUnread: counts.inboxUnread,
        groupsUnread: counts.groupsUnread,
        unreadCount: counts.inboxUnread + counts.groupsUnread,
      };
    }),
  });
});

/**
 * Management view of WhatsApp numbers (Owner sees all; Admin sees assigned).
 */
waLinesRouter.get("/", requireRole("OWNER", "ADMIN"), async (req, res) => {
  const user = currentUser(req);
  await ensureConfiguredWaLine();
  const allowed = await allowedWaPhoneNumberIds(user);

  const lines = await prisma.waPhoneLine.findMany({
    where: allowed !== null ? { phoneNumberId: { in: allowed } } : {},
    orderBy: [{ isActive: "desc" }, { createdAt: "asc" }],
    include: {
      users: {
        where: { user: { offboardedAt: null } },
        select: {
          user: { select: { id: true, name: true, email: true, role: true, isActive: true } },
        },
      },
    },
  });

  const activeCount = await prisma.waPhoneLine.count({ where: { isActive: true } });

  res.json({
    lines: lines.map((l) => ({
      ...serializeWaLine(l),
      assignedUsers: l.users.map((u) => u.user),
    })),
    packageLimits: {
      ...packageLimitsSummary(),
      activeWaLines: activeCount,
    },
  });
});

/**
 * Register/configure a new WhatsApp Business number (OWNER only).
 * Enforces Enterprise 40 Plus max 3 active numbers atomically.
 */
waLinesRouter.post("/", requireRole("OWNER"), async (req, res) => {
  const input = z
    .object({
      phoneNumberId: phoneNumberIdSchema,
      wabaId: wabaIdSchema,
      displayPhone: z.string().trim().min(4).max(40),
      label: z.string().trim().max(80).nullable().optional(),
      department: z.string().trim().max(80).nullable().optional(),
      status: z.enum(["CONNECTED", "DISCONNECTED", "PENDING"]).default("CONNECTED"),
      isActive: z.boolean().default(true),
    })
    .parse(req.body);

  const existing = await prisma.waPhoneLine.findUnique({
    where: { phoneNumberId: input.phoneNumberId },
  });
  if (existing) {
    throw badRequest("A WhatsApp number with this Meta phone number ID already exists");
  }

  const line = await prisma.$transaction(async (tx) => {
    if (input.isActive) {
      await assertActiveWaLineLimit(tx);
    }
    return tx.waPhoneLine.create({
      data: {
        phoneNumberId: input.phoneNumberId,
        wabaId: input.wabaId ?? null,
        displayPhone: input.displayPhone,
        label: input.label ?? null,
        department: input.department ?? null,
        status: input.isActive ? input.status : "DISCONNECTED",
        isActive: input.isActive,
        disabledAt: input.isActive ? null : new Date(),
      },
    });
  });

  await audit(req, "wa_line.created", { type: "wa_line", id: line.id }, {
    phoneNumberId: line.phoneNumberId,
    wabaId: line.wabaId,
    label: line.label,
    isActive: line.isActive,
  });

  res.status(201).json({ line: { ...serializeWaLine(line), assignedUsers: [] } });
});

/**
 * Update a WhatsApp number (label, department, status, enable/disable, or employee assignments).
 * Never physically deletes historical number records.
 */
waLinesRouter.patch("/:id", requireRole("OWNER", "ADMIN"), async (req, res) => {
  const actor = currentUser(req);
  const input = z
    .object({
      displayPhone: z.string().trim().min(4).max(40).optional(),
      wabaId: wabaIdSchema,
      label: z.string().trim().max(80).nullable().optional(),
      department: z.string().trim().max(80).nullable().optional(),
      status: z.enum(["CONNECTED", "DISCONNECTED", "PENDING"]).optional(),
      isActive: z.boolean().optional(),
      userIds: z.array(z.string().min(1)).max(100).optional(),
    })
    .parse(req.body);

  const target = await prisma.waPhoneLine.findUnique({
    where: { id: String(req.params.id) },
    include: { users: { select: { userId: true } } },
  });
  if (!target) throw notFound("WhatsApp number not found");

  if (!isOwner(actor)) {
    const allowed = await allowedWaPhoneNumberIds(actor);
    if (!allowed || !allowed.includes(target.phoneNumberId)) {
      throw forbidden("You can only manage WhatsApp numbers assigned to you");
    }
    if (input.isActive !== undefined || input.wabaId !== undefined) {
      throw forbidden("Only the owner can enable, disable, or change WABA settings on WhatsApp numbers");
    }
  }

  const prevUserIds = new Set(target.users.map((u) => u.userId));
  let affectedUserIds = new Set<string>();

  const updated = await prisma.$transaction(async (tx) => {
    if (input.isActive === true && !target.isActive) {
      await assertActiveWaLineLimit(tx, target.id);
    }

    if (input.userIds !== undefined) {
      const uniqueIds = [...new Set(input.userIds)];
      if (uniqueIds.length) {
        const users = await tx.user.findMany({
          where: { id: { in: uniqueIds }, offboardedAt: null },
          select: { id: true, role: true },
        });
        if (users.length !== uniqueIds.length) {
          throw badRequest("One or more selected users are invalid or offboarded");
        }
        if (!isOwner(actor)) {
          // Admins cannot assign/unassign Owners or themselves
          const nonStaff = users.filter((u) => u.role !== "STAFF");
          if (nonStaff.length) {
            throw forbidden("Admins can only assign employees (Staff) to WhatsApp numbers");
          }
        }
      }

      if (isOwner(actor)) {
        await tx.userWaAccess.deleteMany({ where: { waPhoneLineId: target.id } });
        if (uniqueIds.length) {
          await tx.userWaAccess.createMany({
            data: uniqueIds.map((userId) => ({ userId, waPhoneLineId: target.id })),
            skipDuplicates: true,
          });
        }
        for (const uid of prevUserIds) if (!uniqueIds.includes(uid)) affectedUserIds.add(uid);
        for (const uid of uniqueIds) if (!prevUserIds.has(uid)) affectedUserIds.add(uid);
      } else {
        // Admin updates only STAFF assignments on this line
        const existingStaff = await tx.userWaAccess.findMany({
          where: { waPhoneLineId: target.id, user: { role: "STAFF" } },
          select: { userId: true },
        });
        const prevStaff = new Set(existingStaff.map((s) => s.userId));
        await tx.userWaAccess.deleteMany({
          where: { waPhoneLineId: target.id, user: { role: "STAFF" } },
        });
        if (uniqueIds.length) {
          await tx.userWaAccess.createMany({
            data: uniqueIds.map((userId) => ({ userId, waPhoneLineId: target.id })),
            skipDuplicates: true,
          });
        }
        for (const uid of prevStaff) if (!uniqueIds.includes(uid)) affectedUserIds.add(uid);
        for (const uid of uniqueIds) if (!prevStaff.has(uid)) affectedUserIds.add(uid);
      }
    }

    const nextActive = input.isActive ?? target.isActive;
    const nextStatus =
      input.status ?? (input.isActive === false ? "DISCONNECTED" : input.isActive === true ? "CONNECTED" : target.status);

    return tx.waPhoneLine.update({
      where: { id: target.id },
      data: {
        ...(input.displayPhone !== undefined ? { displayPhone: input.displayPhone } : {}),
        ...(input.wabaId !== undefined ? { wabaId: input.wabaId } : {}),
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(input.department !== undefined ? { department: input.department } : {}),
        status: nextStatus,
        isActive: nextActive,
        disabledAt: nextActive ? null : target.disabledAt ?? new Date(),
      },
      include: {
        users: {
          where: { user: { offboardedAt: null } },
          select: {
            user: { select: { id: true, name: true, email: true, role: true, isActive: true } },
          },
        },
      },
    });
  });

  // Immediately disconnect affected users so Socket.IO rooms refresh on reconnect
  if (input.isActive === false) {
    for (const uid of prevUserIds) affectedUserIds.add(uid);
  }
  for (const uid of affectedUserIds) {
    disconnectUser(uid);
  }

  await audit(req, "wa_line.updated", { type: "wa_line", id: target.id }, {
    label: updated.label,
    department: updated.department,
    status: updated.status,
    isActive: updated.isActive,
    assignmentsChanged: input.userIds !== undefined,
  });

  res.json({
    line: {
      ...serializeWaLine(updated),
      assignedUsers: updated.users.map((u) => u.user),
    },
  });
});
