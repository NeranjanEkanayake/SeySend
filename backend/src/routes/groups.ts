import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { audit } from "../lib/audit.js";
import { normalizePhone, phoneSearchNeedles } from "../lib/phone.js";
import { badRequest, forbidden, notFound } from "../lib/errors.js";
import {
  allowedWaPhoneNumberIds,
  contactScope,
  getAccessibleGroup,
  groupScope,
  groupScopeForStaffId,
  primaryPhoneNumberId,
  resolveQueryPhoneIds,
  resolveRequiredPhoneId,
} from "../lib/access.js";
import { serializeBroadcast, serializeConversation } from "../lib/serialize.js";
import { currentUser, isManager, isOwner, requireAuth } from "../auth/middleware.js";
import { createBroadcast, getBroadcastAudiencePreview } from "../services/broadcasts.js";
import { buildGroupsExcelWorkbook } from "../services/groupsExport.js";
import { groupsExportEmailQueue } from "../queues/index.js";
import { activePhoneNumberId } from "../services/conversations.js";
import { toComposeInput } from "./compose.js";

export const groupsRouter = Router();
groupsRouter.use(requireAuth);

const groupInput = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  /** Move into a Community (internal GroupFolder), or `null` to leave any Community. */
  folderId: z.string().nullable().optional(),
  waPhoneNumberId: z.string().trim().optional(),
  departmentId: z.string().nullable().optional(),
  assignedUserIds: z.array(z.string().min(1)).max(100).optional(),
});

const folderInput = z.object({
  name: z.string().trim().min(1).max(120),
  waPhoneNumberId: z.string().trim().optional(),
});

function folderLineFilter(phoneIds: string[] | null): Prisma.GroupFolderWhereInput {
  if (phoneIds === null) return {};
  if (phoneIds.length === 0) return { id: "__none__" };
  const includesPrimary = phoneIds.includes(primaryPhoneNumberId());
  return {
    OR: [
      { waPhoneNumberId: { in: phoneIds } },
      ...(includesPrimary ? [{ waPhoneNumberId: null }] : []),
    ],
  };
}

function folderScope(
  user: ReturnType<typeof currentUser>,
  phoneIds: string[] | null,
  staffId?: string,
): Prisma.GroupFolderWhereInput {
  const lineWhere = folderLineFilter(phoneIds);
  if (staffId) return { AND: [{ createdById: staffId }, lineWhere] };
  if (isOwner(user) || user.role === "ADMIN") return lineWhere;
  return { AND: [{ createdById: user.id }, lineWhere] };
}

async function getAccessibleFolder(user: ReturnType<typeof currentUser>, folderId: string) {
  const phoneIds = await allowedWaPhoneNumberIds(user);
  const folder = await prisma.groupFolder.findFirst({
    where: { id: folderId, ...folderScope(user, phoneIds) },
  });
  if (!folder) throw notFound("Community not found");
  return folder;
}

/* ---------- Communities (internal GroupFolder; must be registered before /:id) ---------- */

groupsRouter.get("/folders", async (req, res) => {
  const user = currentUser(req);
  const { staffId, phoneNumberId } = z
    .object({ staffId: z.string().optional(), phoneNumberId: z.string().trim().optional() })
    .parse(req.query);
  if (staffId && !isOwner(user)) throw forbidden("Only the owner can oversee staff communities");
  if (staffId) {
    const staff = await prisma.user.findFirst({
      where: { id: staffId, role: "STAFF", isActive: true, offboardedAt: null },
      select: { id: true },
    });
    if (!staff) throw notFound("Staff member not found");
  }

  const phoneIds = await resolveQueryPhoneIds(user, phoneNumberId || undefined);
  if (phoneIds !== null && phoneIds.length === 0) {
    res.json({ folders: [] });
    return;
  }

  const folders = await prisma.groupFolder.findMany({
    where: folderScope(user, phoneIds, staffId),
    orderBy: { name: "asc" },
    include: {
      createdBy: { select: { id: true, name: true } },
      _count: { select: { groups: { where: { archivedAt: null } } } },
    },
  });
  res.json({
    folders: folders.map((f) => ({
      id: f.id,
      name: f.name,
      waPhoneNumberId: f.waPhoneNumberId,
      createdBy: f.createdBy,
      groupCount: f._count.groups,
      createdAt: f.createdAt,
      updatedAt: f.updatedAt,
    })),
  });
});

groupsRouter.post("/folders", async (req, res) => {
  const user = currentUser(req);
  const input = folderInput.parse(req.body);
  const targetPhoneId = await resolveRequiredPhoneId(user, input.waPhoneNumberId);
  const folder = await prisma.groupFolder.create({
    data: { name: input.name, createdById: user.id, waPhoneNumberId: targetPhoneId },
  });
  await audit(req, "group_folder.created", { type: "group_folder", id: folder.id }, {
    name: folder.name,
    waPhoneNumberId: targetPhoneId,
  });
  res.status(201).json({
    folder: {
      id: folder.id,
      name: folder.name,
      waPhoneNumberId: folder.waPhoneNumberId,
      groupCount: 0,
      createdAt: folder.createdAt,
      updatedAt: folder.updatedAt,
    },
  });
});

groupsRouter.patch("/folders/:folderId", async (req, res) => {
  const user = currentUser(req);
  const folder = await getAccessibleFolder(user, req.params.folderId);
  const input = folderInput.parse(req.body);
  const updated = await prisma.groupFolder.update({ where: { id: folder.id }, data: { name: input.name } });
  await audit(req, "group_folder.updated", { type: "group_folder", id: folder.id }, { name: updated.name });
  res.json({ folder: { id: updated.id, name: updated.name, createdAt: updated.createdAt, updatedAt: updated.updatedAt } });
});

groupsRouter.delete("/folders/:folderId", async (req, res) => {
  const user = currentUser(req);
  const folder = await getAccessibleFolder(user, req.params.folderId);
  await prisma.$transaction([
    prisma.group.updateMany({ where: { folderId: folder.id }, data: { folderId: null } }),
    prisma.groupFolder.delete({ where: { id: folder.id } }),
  ]);
  await audit(req, "group_folder.deleted", { type: "group_folder", id: folder.id }, { name: folder.name });
  res.status(204).end();
});

/** Excel backup of all accessible groups + members. Managers only. Must stay before /:id. */
groupsRouter.get("/export", async (req, res) => {
  const user = currentUser(req);
  if (!isManager(user)) throw forbidden("Only owners and admins can export groups");
  const buffer = await buildGroupsExcelWorkbook(user);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}_${pad(now.getUTCHours())}-${pad(now.getUTCMinutes())}`;
  const filename = `recruitment_groups_backup_${stamp}.xlsx`;
  await audit(req, "groups.exported", undefined, { bytes: buffer.length });
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(buffer);
});

/** Queue an immediate groups Excel email (same schedule format). Managers only. */
groupsRouter.post("/export/email", async (req, res) => {
  const user = currentUser(req);
  if (!isManager(user)) throw forbidden("Only owners and admins can email the groups export");
  await groupsExportEmailQueue.add("manual", { trigger: "manual" }, { jobId: `manual-${Date.now()}` });
  await audit(req, "groups.export_email_queued", undefined, { by: user.id });
  res.status(202).json({ ok: true, message: "Groups export email queued" });
});

groupsRouter.get("/", async (req, res) => {
  const user = currentUser(req);
  const { search, staffId, archived, phoneNumberId } = z
    .object({
      search: z.string().optional(),
      /** Owners only: groups created by or assigned to a staff member. */
      staffId: z.string().optional(),
      /** "1" = archived groups only. Omit for the active list. */
      archived: z.enum(["0", "1"]).optional(),
      phoneNumberId: z.string().trim().optional(),
    })
    .parse(req.query);

  if (staffId && !isOwner(user)) throw forbidden("Only the owner can oversee staff groups");
  if (staffId) {
    const staff = await prisma.user.findFirst({
      where: { id: staffId, role: "STAFF", isActive: true, offboardedAt: null },
      select: { id: true },
    });
    if (!staff) throw notFound("Staff member not found");
  }

  const phoneIds = await resolveQueryPhoneIds(user, phoneNumberId || undefined);
  if (phoneIds !== null && phoneIds.length === 0) {
    res.json({ groups: [] });
    return;
  }

  const groups = await prisma.group.findMany({
    where: {
      ...(staffId ? groupScopeForStaffId(staffId, phoneIds) : groupScope(user, phoneIds)),
      archivedAt: archived === "1" ? { not: null } : null,
      ...(search ? { name: { contains: search, mode: "insensitive" } } : {}),
    },
    orderBy: { updatedAt: "desc" },
    include: {
      createdBy: { select: { id: true, name: true } },
      folder: { select: { id: true, name: true } },
      department: { select: { id: true, name: true, kind: true } },
      access: {
        where: { user: { offboardedAt: null } },
        select: { user: { select: { id: true, name: true, role: true } } },
      },
      _count: { select: { members: { where: { archivedAt: null } } } },
    },
  });

  const groupIds = groups.map((g) => g.id);
  const groupLineMap = new Map(groups.map((g) => [g.id, g.waPhoneNumberId ?? activePhoneNumberId()]));
  const unreadByGroup = new Map<string, { unreadCount: number; unreadMembers: number }>();
  if (groupIds.length) {
    const targetLines = [...new Set(groupLineMap.values())];
    const unreadConversations = await prisma.conversation.findMany({
      where: {
        waPhoneNumberId: { in: targetLines },
        unreadCount: { gt: 0 },
        contact: { memberships: { some: { groupId: { in: groupIds }, archivedAt: null } } },
      },
      select: {
        waPhoneNumberId: true,
        unreadCount: true,
        contact: {
          select: {
            memberships: {
              where: { groupId: { in: groupIds }, archivedAt: null },
              select: { groupId: true },
            },
          },
        },
      },
    });
    for (const c of unreadConversations) {
      for (const m of c.contact.memberships) {
        if (groupLineMap.get(m.groupId) !== c.waPhoneNumberId) continue;
        const prev = unreadByGroup.get(m.groupId) ?? { unreadCount: 0, unreadMembers: 0 };
        prev.unreadCount += c.unreadCount;
        prev.unreadMembers += 1;
        unreadByGroup.set(m.groupId, prev);
      }
    }
  }

  res.json({
    groups: groups.map((g) => {
      const unread = unreadByGroup.get(g.id);
      return {
        id: g.id,
        name: g.name,
        description: g.description,
        waPhoneNumberId: g.waPhoneNumberId,
        folderId: g.folderId,
        folder: g.folder,
        departmentId: g.departmentId,
        department: g.department,
        createdBy: g.createdBy,
        assignedUsers: g.access.map((a) => a.user),
        memberCount: g._count.members,
        archivedAt: g.archivedAt,
        unreadCount: unread?.unreadCount ?? 0,
        unreadMembers: unread?.unreadMembers ?? 0,
        createdAt: g.createdAt,
        updatedAt: g.updatedAt,
      };
    }),
  });
});

groupsRouter.post("/", async (req, res) => {
  const user = currentUser(req);
  const { folderId, waPhoneNumberId, departmentId, assignedUserIds, ...input } = groupInput.parse(req.body);
  const targetPhoneId = await resolveRequiredPhoneId(user, waPhoneNumberId);
  if (folderId) {
    const folder = await getAccessibleFolder(user, folderId);
    if (folder.waPhoneNumberId && folder.waPhoneNumberId !== targetPhoneId) {
      throw badRequest("Selected Community belongs to a different WhatsApp business number");
    }
  }
  const group = await prisma.group.create({
    data: {
      ...input,
      createdById: user.id,
      folderId: folderId ?? null,
      waPhoneNumberId: targetPhoneId,
      departmentId: departmentId ?? null,
      ...(assignedUserIds?.length && isManager(user)
        ? {
            access: {
              createMany: {
                data: [...new Set(assignedUserIds)].map((userId) => ({ userId })),
                skipDuplicates: true,
              },
            },
          }
        : {}),
    },
  });
  await audit(req, "group.created", { type: "group", id: group.id }, {
    name: group.name,
    folderId,
    waPhoneNumberId: targetPhoneId,
  });
  res.status(201).json({ group });
});

groupsRouter.get("/:id", async (req, res) => {
  const group = await getAccessibleGroup(currentUser(req), req.params.id);
  const [memberCount, createdBy, department, access] = await Promise.all([
    prisma.groupMember.count({ where: { groupId: group.id, archivedAt: null } }),
    prisma.user.findUnique({ where: { id: group.createdById }, select: { id: true, name: true } }),
    group.departmentId
      ? prisma.department.findUnique({ where: { id: group.departmentId }, select: { id: true, name: true, kind: true } })
      : Promise.resolve(null),
    prisma.groupAccess.findMany({
      where: { groupId: group.id, user: { offboardedAt: null } },
      select: { user: { select: { id: true, name: true, role: true } } },
    }),
  ]);
  res.json({
    group: {
      ...group,
      memberCount,
      createdBy,
      department,
      assignedUsers: access.map((a) => a.user),
    },
  });
});

groupsRouter.patch("/:id", async (req, res) => {
  const user = currentUser(req);
  const group = await getAccessibleGroup(user, req.params.id);
  const input = groupInput.partial().parse(req.body);
  if (input.waPhoneNumberId !== undefined && input.waPhoneNumberId !== group.waPhoneNumberId) {
    throw badRequest("Moving a group between different WhatsApp numbers requires a dedicated migration");
  }
  if (input.folderId != null) {
    const folder = await getAccessibleFolder(user, input.folderId);
    if (folder.waPhoneNumberId && group.waPhoneNumberId && folder.waPhoneNumberId !== group.waPhoneNumberId) {
      throw badRequest("Cannot move a group into a Community belonging to a different WhatsApp number");
    }
  }
  const updated = await prisma.$transaction(async (tx) => {
    if (input.assignedUserIds !== undefined) {
      if (!isManager(user)) throw forbidden("Only owners and admins can manage group member assignments");
      await tx.groupAccess.deleteMany({ where: { groupId: group.id } });
      const unique = [...new Set(input.assignedUserIds)];
      if (unique.length) {
        await tx.groupAccess.createMany({
          data: unique.map((userId) => ({ groupId: group.id, userId })),
          skipDuplicates: true,
        });
      }
    }
    return tx.group.update({
      where: { id: group.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.folderId !== undefined ? { folderId: input.folderId } : {}),
        ...(input.departmentId !== undefined ? { departmentId: input.departmentId } : {}),
      },
      include: {
        folder: { select: { id: true, name: true } },
        department: { select: { id: true, name: true, kind: true } },
      },
    });
  });
  await audit(req, "group.updated", { type: "group", id: group.id }, input);
  res.json({ group: updated });
});

groupsRouter.delete("/:id", async (req, res) => {
  const group = await getAccessibleGroup(currentUser(req), req.params.id);
  await prisma.group.update({ where: { id: group.id }, data: { archivedAt: new Date() } });
  await audit(req, "group.archived", { type: "group", id: group.id });
  res.status(204).end();
});

groupsRouter.post("/:id/restore", async (req, res) => {
  const group = await getAccessibleGroup(currentUser(req), req.params.id);
  if (!group.archivedAt) throw badRequest("This group is already active");
  const updated = await prisma.group.update({ where: { id: group.id }, data: { archivedAt: null } });
  await audit(req, "group.restored", { type: "group", id: group.id });
  res.json({ group: updated });
});

/* ---------- Members ---------- */

groupsRouter.get("/:id/members", async (req, res) => {
  const group = await getAccessibleGroup(currentUser(req), req.params.id);
  const { search, skip, take, archived } = z
    .object({
      search: z.string().optional(),
      skip: z.coerce.number().min(0).default(0),
      take: z.coerce.number().min(1).max(100).default(50),
      /** "1" = archived only, "0"/omit = active only, "all" = both */
      archived: z.enum(["0", "1", "all"]).optional().default("0"),
    })
    .parse(req.query);

  const where = {
    groupId: group.id,
    ...(archived === "all" ? {} : archived === "1" ? { archivedAt: { not: null } } : { archivedAt: null }),
    ...(search
      ? {
          contact: {
            OR: [
              ...phoneSearchNeedles(search).map((digits) => ({ phone: { contains: digits } })),
              { name: { contains: search, mode: "insensitive" as const } },
              { waProfileName: { contains: search, mode: "insensitive" as const } },
            ],
          },
        }
      : {}),
  };

  const members = await prisma.groupMember.findMany({
    where,
    skip,
    take,
    orderBy: { addedAt: "desc" },
    select: {
      contactId: true,
      addedAt: true,
      archivedAt: true,
      contact: {
        select: {
          phone: true,
          name: true,
          waProfileName: true,
          optedOutAt: true,
        },
      },
    },
  });

  const phoneId = group.waPhoneNumberId ?? activePhoneNumberId();
  const contactIds = members.map((m) => m.contactId);
  const conversations =
    contactIds.length === 0
      ? []
      : await prisma.conversation.findMany({
          where: { contactId: { in: contactIds }, waPhoneNumberId: phoneId },
          select: { id: true, contactId: true },
        });
  const convByContact = new Map(conversations.map((c) => [c.contactId, c.id]));

  let total: number | undefined;
  if (skip === 0) {
    total = await prisma.groupMember.count({ where });
  }

  res.json({
    ...(total !== undefined ? { total } : {}),
    hasMore: members.length === take,
    members: members.map((m) => ({
      contactId: m.contactId,
      phone: m.contact.phone,
      name: m.contact.name ?? m.contact.waProfileName,
      optedOut: !!m.contact.optedOutAt,
      conversationId: convByContact.get(m.contactId) ?? null,
      addedAt: m.addedAt,
      archivedAt: m.archivedAt,
    })),
  });
});

groupsRouter.post("/:id/members", async (req, res) => {
  const user = currentUser(req);
  const group = await getAccessibleGroup(user, req.params.id);
  const body = z
    .object({
      contacts: z
        .array(z.object({ phone: z.string().min(3).max(32), name: z.string().trim().max(100).optional() }))
        .max(5000)
        .optional(),
      /** Existing saved contacts (from the Contacts directory). */
      contactIds: z.array(z.string().min(1)).max(5000).optional(),
    })
    .parse(req.body);

  const invalid: string[] = [];
  const valid = new Map<string, string | undefined>();

  if (body.contactIds?.length) {
    const allowed = await allowedWaPhoneNumberIds(user);
    const existing = await prisma.contact.findMany({
      where: { id: { in: body.contactIds }, ...contactScope(user, allowed) },
      select: { phone: true, name: true },
    });
    for (const c of existing) valid.set(c.phone, c.name ?? undefined);
  }

  for (const c of body.contacts ?? []) {
    const phone = normalizePhone(c.phone);
    if (!phone) invalid.push(c.phone);
    else valid.set(phone, c.name || valid.get(phone));
  }

  if (!valid.size && !invalid.length) throw badRequest("Add at least one contact or phone number");

  let added = 0;
  const entries = [...valid.entries()];
  for (let i = 0; i < entries.length; i += 500) {
    const chunk = entries.slice(i, i + 500);
    await prisma.contact.createMany({
      data: chunk.map(([phone, name]) => ({ phone, name, createdById: user.id })),
      skipDuplicates: true,
    });
    // Claim unowned contacts and fill names when missing.
    for (const [phone, name] of chunk) {
      await prisma.contact.updateMany({
        where: { phone, createdById: null },
        data: { createdById: user.id, ...(name ? { name } : {}) },
      });
      if (name) await prisma.contact.updateMany({ where: { phone, name: null }, data: { name } });
    }
    const ids = await prisma.contact.findMany({
      where: { phone: { in: chunk.map(([p]) => p) } },
      select: { id: true },
    });
    const result = await prisma.groupMember.createMany({
      data: ids.map(({ id }) => ({ groupId: group.id, contactId: id, addedById: user.id })),
      skipDuplicates: true,
    });
    added += result.count;
  }

  await prisma.group.update({ where: { id: group.id }, data: { updatedAt: new Date() } });
  await audit(req, "group.members_added", { type: "group", id: group.id }, { added, invalid: invalid.length });
  res.json({ added, alreadyMembers: valid.size - added, invalid });
});

/**
 * Move members from this group into another (existing or newly created).
 * They are removed from the source group — not copied.
 */
groupsRouter.post("/:id/members/move", async (req, res) => {
  const user = currentUser(req);
  const source = await getAccessibleGroup(user, req.params.id);
  const body = z
    .object({
      contactIds: z.array(z.string().min(1)).min(1).max(5000),
      targetGroupId: z.string().min(1).optional(),
      newGroup: groupInput.optional(),
    })
    .refine((v) => !!v.targetGroupId || !!v.newGroup, {
      message: "Provide targetGroupId or newGroup",
    })
    .parse(req.body);

  if (body.targetGroupId && body.targetGroupId === source.id) {
    throw badRequest("Choose a different group than the current one");
  }

  let targetId = body.targetGroupId ?? null;
  if (body.newGroup) {
    const created = await prisma.group.create({
      data: { ...body.newGroup, createdById: user.id },
    });
    await audit(req, "group.created", { type: "group", id: created.id }, { name: created.name, via: "member_move" });
    targetId = created.id;
  } else if (targetId) {
    await getAccessibleGroup(user, targetId);
  }
  if (!targetId) throw badRequest("Target group required");

  const inSource = await prisma.groupMember.findMany({
    where: { groupId: source.id, contactId: { in: body.contactIds } },
    select: { contactId: true },
  });
  const ids = inSource.map((m) => m.contactId);
  if (!ids.length) throw badRequest("None of the selected contacts are members of this group");

  await prisma.$transaction(async (tx) => {
    await tx.groupMember.createMany({
      data: ids.map((contactId) => ({ groupId: targetId!, contactId, addedById: user.id })),
      skipDuplicates: true,
    });
    // Un-archive if they already existed archived in the target.
    await tx.groupMember.updateMany({
      where: { groupId: targetId!, contactId: { in: ids }, archivedAt: { not: null } },
      data: { archivedAt: null },
    });
    await tx.groupMember.deleteMany({
      where: { groupId: source.id, contactId: { in: ids } },
    });
    await tx.group.update({ where: { id: source.id }, data: { updatedAt: new Date() } });
    await tx.group.update({ where: { id: targetId! }, data: { updatedAt: new Date() } });
  });

  const target = await prisma.group.findUniqueOrThrow({
    where: { id: targetId },
    select: { id: true, name: true },
  });
  await audit(req, "group.members_moved", { type: "group", id: source.id }, {
    toGroupId: target.id,
    count: ids.length,
  });
  res.json({ moved: ids.length, targetGroup: target });
});

/** Soft-archive: excluded from broadcasts / active chats until unarchived. */
groupsRouter.post("/:id/members/:contactId/archive", async (req, res) => {
  const group = await getAccessibleGroup(currentUser(req), req.params.id);
  const result = await prisma.groupMember.updateMany({
    where: { groupId: group.id, contactId: req.params.contactId, archivedAt: null },
    data: { archivedAt: new Date() },
  });
  if (!result.count) throw badRequest("Member not found or already archived");
  await audit(req, "group.member_archived", { type: "group", id: group.id }, { contactId: req.params.contactId });
  res.json({ ok: true });
});

groupsRouter.post("/:id/members/:contactId/unarchive", async (req, res) => {
  const group = await getAccessibleGroup(currentUser(req), req.params.id);
  const result = await prisma.groupMember.updateMany({
    where: { groupId: group.id, contactId: req.params.contactId, archivedAt: { not: null } },
    data: { archivedAt: null },
  });
  if (!result.count) throw badRequest("Member not found or not archived");
  await audit(req, "group.member_unarchived", { type: "group", id: group.id }, { contactId: req.params.contactId });
  res.json({ ok: true });
});

/** Hard-remove from group — OWNER/ADMIN only. */
groupsRouter.delete("/:id/members/:contactId", async (req, res) => {
  const user = currentUser(req);
  if (!isManager(user)) throw forbidden("Only admins can permanently remove members");
  const group = await getAccessibleGroup(user, req.params.id);
  await prisma.groupMember.deleteMany({ where: { groupId: group.id, contactId: req.params.contactId } });
  await audit(req, "group.member_removed", { type: "group", id: group.id }, { contactId: req.params.contactId });
  res.status(204).end();
});

/* ---------- Per-member inboxes for this group ---------- */

groupsRouter.get("/:id/conversations", async (req, res) => {
  const group = await getAccessibleGroup(currentUser(req), req.params.id);
  const { unreadOnly, archived } = z
    .object({
      unreadOnly: z.string().optional().transform((v) => v === "true" || v === "1"),
      /** "1" = archived members only; omit/"0" = active members */
      archived: z.enum(["0", "1"]).optional().default("0"),
    })
    .parse(req.query);
  const membershipFilter =
    archived === "1"
      ? { groupId: group.id, archivedAt: { not: null } }
      : { groupId: group.id, archivedAt: null };
  const conversations = await prisma.conversation.findMany({
    where: {
      waPhoneNumberId: group.waPhoneNumberId ?? activePhoneNumberId(),
      contact: { memberships: { some: membershipFilter } },
      lastMessageAt: { not: null },
      ...(unreadOnly ? { unreadCount: { gt: 0 } } : {}),
    },
    // Newest message stays at the top. Reading a chat must not move it out of this list.
    orderBy: [{ lastMessageAt: "desc" }],
    take: 200,
    include: {
      contact: true,
      messages: { orderBy: { createdAt: "desc" }, take: 1, include: { sentBy: { select: { id: true, name: true } } } },
    },
  });
  res.json({ conversations: conversations.map(serializeConversation) });
});

/* ---------- Broadcasts ---------- */

groupsRouter.get("/:id/broadcasts", async (req, res) => {
  const group = await getAccessibleGroup(currentUser(req), req.params.id);
  const broadcasts = await prisma.broadcast.findMany({
    where: { groupId: group.id },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: { createdBy: { select: { id: true, name: true } } },
  });
  res.json({ broadcasts: broadcasts.map(serializeBroadcast) });
});

/** Audience breakdown by Meta 24h window — call before confirming a group send. */
groupsRouter.get("/:id/broadcasts/preview", async (req, res) => {
  const group = await getAccessibleGroup(currentUser(req), req.params.id);
  const preview = await getBroadcastAudiencePreview(group.id);
  res.json({ preview });
});

groupsRouter.post("/:id/broadcasts", async (req, res) => {
  const user = currentUser(req);
  const group = await getAccessibleGroup(user, req.params.id);
  const audience = z.enum(["all", "outside_window"]).optional().parse(req.body?.audience);
  const waPhoneNumberId = z.string().trim().optional().parse(req.body?.waPhoneNumberId);
  const input = toComposeInput(user.id, req.body);
  const broadcast = await createBroadcast(user, group.id, input, { audience, waPhoneNumberId });
  await audit(req, "broadcast.created", { type: "broadcast", id: broadcast.id }, {
    groupId: group.id,
    waPhoneNumberId: broadcast.waPhoneNumberId,
    kind: input.kind,
    audience: audience ?? "all",
    recipients: broadcast.totalRecipients,
  });
  res.status(202).json({ broadcast: serializeBroadcast(broadcast) });
});
