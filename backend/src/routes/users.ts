import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import type { Role } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { badRequest, forbidden, notFound } from "../lib/errors.js";
import { audit } from "../lib/audit.js";
import { currentUser, requireAuth, requireRole, type AuthUser } from "../auth/middleware.js";
import { revokeAllSessions } from "../auth/tokens.js";
import { disconnectUser } from "../realtime/emitter.js";
import { passwordSchema } from "./auth.js";
import { ensureConfiguredWaLine, serializeWaLine } from "../lib/waLines.js";

export const usersRouter = Router();
usersRouter.use(requireAuth, requireRole("OWNER", "ADMIN"));

const select = {
  id: true,
  email: true,
  name: true,
  role: true,
  isActive: true,
  createdAt: true,
  lastLoginAt: true,
  _count: { select: { groups: true } },
  waAccess: {
    select: {
      line: { select: { id: true, phoneNumberId: true, displayPhone: true, label: true, isActive: true } },
    },
  },
} as const;

function serializeUser(u: {
  id: string;
  email: string;
  name: string;
  role: Role;
  isActive: boolean;
  createdAt: Date;
  lastLoginAt: Date | null;
  _count: { groups: number };
  waAccess: { line: { id: string; phoneNumberId: string; displayPhone: string; label: string | null; isActive: boolean } }[];
}) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    isActive: u.isActive,
    createdAt: u.createdAt,
    lastLoginAt: u.lastLoginAt,
    _count: u._count,
    waLines: u.waAccess.map((a) => serializeWaLine(a.line)),
  };
}

/** Owners manage everyone; admins can only manage staff accounts. */
function assertCanManage(actor: AuthUser, targetRole: Role) {
  if (actor.role === "OWNER") return;
  if (targetRole !== "STAFF") throw forbidden("Only the owner can manage owner/admin accounts");
}

async function setWaAccess(userId: string, waPhoneLineIds: string[] | undefined, role: Role) {
  // Managers can use every line; we still store assignments for display consistency when provided.
  if (waPhoneLineIds === undefined) return;
  const unique = [...new Set(waPhoneLineIds)];
  if (role === "STAFF" && unique.length === 0) {
    throw badRequest("Assign at least one WhatsApp number this staff member can use");
  }
  if (unique.length) {
    const lines = await prisma.waPhoneLine.findMany({ where: { id: { in: unique }, isActive: true } });
    if (lines.length !== unique.length) throw badRequest("One or more WhatsApp numbers are invalid");
  }
  await prisma.$transaction([
    prisma.userWaAccess.deleteMany({ where: { userId } }),
    ...(unique.length
      ? [
          prisma.userWaAccess.createMany({
            data: unique.map((waPhoneLineId) => ({ userId, waPhoneLineId })),
          }),
        ]
      : []),
  ]);
}

usersRouter.get("/wa-lines", async (_req, res) => {
  const lines = await ensureConfiguredWaLine();
  res.json({ lines: lines.map(serializeWaLine) });
});

usersRouter.get("/", async (_req, res) => {
  await ensureConfiguredWaLine();
  const users = await prisma.user.findMany({ select, orderBy: [{ role: "asc" }, { name: "asc" }] });
  res.json({ users: users.map(serializeUser) });
});

usersRouter.post("/", async (req, res) => {
  const actor = currentUser(req);
  const input = z
    .object({
      email: z.string().email().toLowerCase(),
      name: z.string().trim().min(1).max(100),
      password: passwordSchema,
      role: z.enum(["OWNER", "ADMIN", "STAFF"]).default("STAFF"),
      waPhoneLineIds: z.array(z.string().min(1)).max(50).optional(),
    })
    .parse(req.body);
  assertCanManage(actor, input.role);

  if (await prisma.user.findUnique({ where: { email: input.email } })) {
    throw badRequest("A user with this email already exists");
  }

  const lines = await ensureConfiguredWaLine();
  let waPhoneLineIds = input.waPhoneLineIds;
  if (waPhoneLineIds === undefined && lines.length === 1) {
    waPhoneLineIds = [lines[0].id];
  }

  const user = await prisma.user.create({
    data: {
      email: input.email,
      name: input.name,
      role: input.role,
      passwordHash: await bcrypt.hash(input.password, 12),
    },
    select,
  });
  await setWaAccess(user.id, waPhoneLineIds, user.role);
  const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select });
  await audit(req, "user.created", { type: "user", id: user.id }, { role: user.role, email: user.email });
  res.status(201).json({ user: serializeUser(fresh) });
});

usersRouter.patch("/:id", async (req, res) => {
  const actor = currentUser(req);
  const input = z
    .object({
      name: z.string().trim().min(1).max(100).optional(),
      role: z.enum(["OWNER", "ADMIN", "STAFF"]).optional(),
      isActive: z.boolean().optional(),
      password: passwordSchema.optional(),
      waPhoneLineIds: z.array(z.string().min(1)).max(50).optional(),
    })
    .parse(req.body);

  const target = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!target) throw notFound("User not found");
  assertCanManage(actor, target.role);
  if (input.role) assertCanManage(actor, input.role);

  if (target.id === actor.id && (input.role || input.isActive === false)) {
    throw badRequest("You cannot change your own role or deactivate yourself");
  }
  const demotingOwner = !!input.role && input.role !== "OWNER";
  if (target.role === "OWNER" && (demotingOwner || input.isActive === false)) {
    const owners = await prisma.user.count({ where: { role: "OWNER", isActive: true } });
    if (owners <= 1) throw badRequest("At least one active owner is required");
  }

  const nextRole = input.role ?? target.role;
  await setWaAccess(target.id, input.waPhoneLineIds, nextRole);

  const user = await prisma.user.update({
    where: { id: target.id },
    data: {
      name: input.name,
      role: input.role,
      isActive: input.isActive,
      passwordHash: input.password ? await bcrypt.hash(input.password, 12) : undefined,
    },
    select,
  });

  if (input.isActive === false || input.password || input.role) {
    await revokeAllSessions(target.id);
    disconnectUser(target.id);
  }
  await audit(req, "user.updated", { type: "user", id: target.id }, {
    ...input,
    password: input.password ? "[changed]" : undefined,
  });
  res.json({ user: serializeUser(user) });
});

usersRouter.delete("/:id", async (req, res) => {
  const actor = currentUser(req);
  const target = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!target) throw notFound("User not found");
  assertCanManage(actor, target.role);

  if (target.id === actor.id) throw badRequest("You cannot delete your own account");
  if (target.role === "OWNER") {
    const owners = await prisma.user.count({ where: { role: "OWNER", isActive: true } });
    if (owners <= 1) throw badRequest("At least one owner is required");
  }

  // Reassign ownership of groups/contacts/broadcasts so history is kept under the manager.
  await prisma.$transaction([
    prisma.group.updateMany({ where: { createdById: target.id }, data: { createdById: actor.id } }),
    prisma.contact.updateMany({ where: { createdById: target.id }, data: { createdById: actor.id } }),
    prisma.broadcast.updateMany({ where: { createdById: target.id }, data: { createdById: actor.id } }),
    prisma.user.delete({ where: { id: target.id } }),
  ]);
  await revokeAllSessions(target.id);
  disconnectUser(target.id);
  await audit(req, "user.deleted", { type: "user", id: target.id }, { email: target.email, role: target.role });
  res.status(204).end();
});
