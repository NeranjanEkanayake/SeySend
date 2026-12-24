import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import type { Prisma, Role } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { badRequest, forbidden, notFound } from "../lib/errors.js";
import { audit } from "../lib/audit.js";
import { currentUser, isOwner, requireAuth, requireRole, type AuthUser } from "../auth/middleware.js";
import { revokeAllSessions } from "../auth/tokens.js";
import { disconnectUser } from "../realtime/emitter.js";
import { allowedWaPhoneNumberIds } from "../lib/access.js";
import { passwordSchema } from "./auth.js";
import {
  ensureConfiguredWaLine,
  LOCK_USER_SEATS,
  packageLimitsSummary,
  serializeWaLine,
} from "../lib/waLines.js";

export const usersRouter = Router();
usersRouter.use(requireAuth, requireRole("OWNER", "ADMIN"));

const select = {
  id: true,
  email: true,
  name: true,
  role: true,
  isActive: true,
  offboardedAt: true,
  createdAt: true,
  lastLoginAt: true,
  _count: { select: { groups: true } },
  waAccess: {
    select: {
      line: {
        select: {
          id: true,
          phoneNumberId: true,
          wabaId: true,
          displayPhone: true,
          label: true,
          department: true,
          status: true,
          isActive: true,
          disabledAt: true,
        },
      },
    },
  },
  departments: {
    select: {
      department: { select: { id: true, name: true, kind: true } },
    },
  },
  groupAccess: {
    select: {
      group: { select: { id: true, name: true, waPhoneNumberId: true } },
    },
  },
} as const;

type SelectedUser = Prisma.UserGetPayload<{ select: typeof select }>;

function serializeUser(u: SelectedUser) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    isActive: u.isActive,
    offboardedAt: u.offboardedAt,
    createdAt: u.createdAt,
    lastLoginAt: u.lastLoginAt,
    _count: u._count,
    waLines: u.waAccess.map((a) => serializeWaLine(a.line)),
    departments: u.departments.map((d) => d.department),
    assignedGroups: u.groupAccess.map((g) => g.group),
  };
}

/** Owners manage everyone; admins can only manage staff accounts. */
function assertCanManage(actor: AuthUser, targetRole: Role) {
  if (actor.role === "OWNER") return;
  if (targetRole !== "STAFF") throw forbidden("Only the owner can manage owner/admin accounts");
}

async function assertCanAssignWaLines(
  tx: Prisma.TransactionClient,
  actor: AuthUser,
  waPhoneLineIds: string[],
) {
  if (!waPhoneLineIds.length) return;
  const lines = await tx.waPhoneLine.findMany({
    where: { id: { in: waPhoneLineIds }, isActive: true },
  });
  if (lines.length !== waPhoneLineIds.length) {
    throw badRequest("One or more WhatsApp numbers are invalid or disabled");
  }
  if (!isOwner(actor)) {
    const actorAllowed = await allowedWaPhoneNumberIds(actor);
    const allowedSet = new Set(actorAllowed ?? []);
    if (lines.some((l) => !allowedSet.has(l.phoneNumberId))) {
      throw forbidden("You can only assign WhatsApp numbers that are assigned to your account");
    }
  }
}

async function setWaAccess(
  tx: Prisma.TransactionClient,
  actor: AuthUser,
  userId: string,
  waPhoneLineIds: string[] | undefined,
) {
  if (waPhoneLineIds === undefined) return;
  const unique = [...new Set(waPhoneLineIds)];
  await assertCanAssignWaLines(tx, actor, unique);
  await tx.userWaAccess.deleteMany({ where: { userId } });
  if (unique.length) {
    await tx.userWaAccess.createMany({
      data: unique.map((waPhoneLineId) => ({ userId, waPhoneLineId })),
    });
  }
}

async function setDepartments(
  tx: Prisma.TransactionClient,
  userId: string,
  departmentIds: string[] | undefined,
) {
  if (departmentIds === undefined) return;
  const unique = [...new Set(departmentIds)];
  if (unique.length) {
    const found = await tx.department.count({ where: { id: { in: unique } } });
    if (found !== unique.length) throw badRequest("One or more departments are invalid");
  }
  await tx.userDepartment.deleteMany({ where: { userId } });
  if (unique.length) {
    await tx.userDepartment.createMany({
      data: unique.map((departmentId) => ({ userId, departmentId })),
    });
  }
}

async function setGroupAccess(
  tx: Prisma.TransactionClient,
  userId: string,
  groupIds: string[] | undefined,
) {
  if (groupIds === undefined) return;
  const unique = [...new Set(groupIds)];
  if (unique.length) {
    const found = await tx.group.count({ where: { id: { in: unique }, archivedAt: null } });
    if (found !== unique.length) throw badRequest("One or more groups are invalid");
  }
  await tx.groupAccess.deleteMany({ where: { userId } });
  if (unique.length) {
    await tx.groupAccess.createMany({
      data: unique.map((groupId) => ({ userId, groupId })),
    });
  }
}

usersRouter.get("/wa-lines", async (req, res) => {
  const actor = currentUser(req);
  const all = await ensureConfiguredWaLine();
  if (isOwner(actor)) {
    res.json({ lines: all.map(serializeWaLine) });
    return;
  }
  const allowed = new Set((await allowedWaPhoneNumberIds(actor)) ?? []);
  res.json({ lines: all.filter((l) => allowed.has(l.phoneNumberId)).map(serializeWaLine) });
});

usersRouter.get("/", async (req, res) => {
  await ensureConfiguredWaLine();
  const { includeOffboarded } = z
    .object({ includeOffboarded: z.enum(["0", "1"]).optional() })
    .parse(req.query);

  const where = includeOffboarded === "1" ? {} : { offboardedAt: null };
  const [users, usedSeats, activeWaLines] = await Promise.all([
    prisma.user.findMany({ where, select, orderBy: [{ role: "asc" }, { name: "asc" }] }),
    prisma.user.count({ where: { offboardedAt: null } }),
    prisma.waPhoneLine.count({ where: { isActive: true } }),
  ]);

  const nonOffboarded = users.filter((u) => !u.offboardedAt);
  const summary = {
    totalSeats: usedSeats,
    owners: nonOffboarded.filter((u) => u.role === "OWNER").length,
    admins: nonOffboarded.filter((u) => u.role === "ADMIN").length,
    staff: nonOffboarded.filter((u) => u.role === "STAFF").length,
    active: nonOffboarded.filter((u) => u.isActive).length,
    disabled: nonOffboarded.filter((u) => !u.isActive).length,
  };

  res.json({
    users: users.map(serializeUser),
    summary,
    packageLimits: {
      ...packageLimitsSummary(),
      usedSeats,
      remainingSeats: Math.max(0, config.PACKAGE_MAX_USERS - usedSeats),
      activeWaLines,
    },
  });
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
      departmentIds: z.array(z.string().min(1)).max(50).optional(),
      groupIds: z.array(z.string().min(1)).max(200).optional(),
    })
    .parse(req.body);
  assertCanManage(actor, input.role);

  const passwordHash = await bcrypt.hash(input.password, 12);

  // Transaction-safe Enterprise 40 Plus seat enforcement using Postgres advisory lock.
  const fresh = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_USER_SEATS})`;
    const seatCount = await tx.user.count({ where: { offboardedAt: null } });
    if (seatCount >= config.PACKAGE_MAX_USERS) {
      throw badRequest(
        `Your ${config.PACKAGE_NAME} package supports up to ${config.PACKAGE_MAX_USERS} user accounts. Remove an existing account or contact Seyquanta Labs to upgrade your package.`,
      );
    }

    if (await tx.user.findUnique({ where: { email: input.email } })) {
      throw badRequest("A user with this email already exists");
    }

    const user = await tx.user.create({
      data: {
        email: input.email,
        name: input.name,
        role: input.role,
        passwordHash,
      },
      select: { id: true },
    });

    // Strict explicit permissions: never auto-assign a default WhatsApp line.
    await setWaAccess(tx, actor, user.id, input.waPhoneLineIds);
    await setDepartments(tx, user.id, input.departmentIds);
    await setGroupAccess(tx, user.id, input.groupIds);

    return tx.user.findUniqueOrThrow({ where: { id: user.id }, select });
  });

  await audit(req, "user.created", { type: "user", id: fresh.id }, {
    role: fresh.role,
    email: fresh.email,
    waLineCount: fresh.waAccess.length,
  });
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
      departmentIds: z.array(z.string().min(1)).max(50).optional(),
      groupIds: z.array(z.string().min(1)).max(200).optional(),
    })
    .parse(req.body);

  const target = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!target || target.offboardedAt) throw notFound("User not found");

  if (target.id === actor.id) {
    if (input.role || input.isActive === false || input.waPhoneLineIds !== undefined) {
      throw badRequest("You cannot change your own role, permissions, or deactivate yourself");
    }
  } else {
    assertCanManage(actor, target.role);
  }
  if (input.role) assertCanManage(actor, input.role);

  const demotingOwner = !!input.role && input.role !== "OWNER";
  if (target.role === "OWNER" && (demotingOwner || input.isActive === false)) {
    const owners = await prisma.user.count({
      where: { role: "OWNER", isActive: true, offboardedAt: null },
    });
    if (owners <= 1) throw badRequest("At least one active owner is required");
  }

  const passwordHash = input.password ? await bcrypt.hash(input.password, 12) : undefined;

  const user = await prisma.$transaction(async (tx) => {
    await setWaAccess(tx, actor, target.id, input.waPhoneLineIds);
    await setDepartments(tx, target.id, input.departmentIds);
    await setGroupAccess(tx, target.id, input.groupIds);

    return tx.user.update({
      where: { id: target.id },
      data: {
        name: input.name,
        role: input.role,
        isActive: input.isActive,
        passwordHash,
      },
      select,
    });
  });

  if (input.isActive === false || input.password || input.role) {
    await revokeAllSessions(target.id);
    disconnectUser(target.id);
  } else if (input.waPhoneLineIds !== undefined || input.groupIds !== undefined) {
    // Immediately invalidate active Socket.IO room subscriptions when access changes.
    disconnectUser(target.id);
  }

  await audit(req, "user.updated", { type: "user", id: target.id }, {
    ...input,
    password: input.password ? "[changed]" : undefined,
  });
  res.json({ user: serializeUser(user) });
});

/**
 * Offboard (soft-delete) an employee account:
 * - Releases the Enterprise 40 Plus seat immediately
 * - Revokes all sessions & active Socket.IO connections
 * - Removes active line, department, group, and template assignments
 * - Minimizes personal email while preserving ALL messages, broadcasts, groups, communities, contacts, and audits
 */
usersRouter.delete("/:id", async (req, res) => {
  const actor = currentUser(req);
  const { reassignToUserId } = z
    .object({ reassignToUserId: z.string().min(1).optional() })
    .parse(req.query);

  const target = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!target || target.offboardedAt) throw notFound("User not found");
  assertCanManage(actor, target.role);

  if (target.id === actor.id) throw badRequest("You cannot offboard your own account");
  if (target.role === "OWNER") {
    const owners = await prisma.user.count({
      where: { role: "OWNER", isActive: true, offboardedAt: null },
    });
    if (owners <= 1) throw badRequest("At least one active owner is required");
  }

  if (reassignToUserId) {
    const replacement = await prisma.user.findFirst({
      where: { id: reassignToUserId, isActive: true, offboardedAt: null },
      select: { id: true },
    });
    if (!replacement) throw badRequest("Replacement user is invalid or inactive");
  }

  const offboardedEmail = `offboarded+${target.id}@seysend.invalid`;
  const archivedPasswordHash = await bcrypt.hash(`offboarded-${target.id}-${Date.now()}`, 10);

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_USER_SEATS})`;
    await tx.session.updateMany({
      where: { userId: target.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await tx.userWaAccess.deleteMany({ where: { userId: target.id } });
    await tx.userDepartment.deleteMany({ where: { userId: target.id } });
    await tx.groupAccess.deleteMany({ where: { userId: target.id } });
    await tx.templatePermission.deleteMany({ where: { userId: target.id } });

    // Optional active-group handover while preserving original creator attribution unless explicitly reassigned.
    if (reassignToUserId) {
      await tx.group.updateMany({
        where: { createdById: target.id, archivedAt: null },
        data: { createdById: reassignToUserId },
      });
      await tx.groupFolder.updateMany({
        where: { createdById: target.id },
        data: { createdById: reassignToUserId },
      });
    }

    await tx.user.update({
      where: { id: target.id },
      data: {
        isActive: false,
        offboardedAt: new Date(),
        email: offboardedEmail,
        passwordHash: archivedPasswordHash,
      },
    });
  });

  disconnectUser(target.id);
  await audit(req, "user.offboarded", { type: "user", id: target.id }, {
    role: target.role,
    reassignedTo: reassignToUserId ?? null,
  });
  res.status(204).end();
});
