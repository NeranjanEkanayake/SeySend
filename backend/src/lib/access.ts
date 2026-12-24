import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { config } from "../config.js";
import { forbidden, notFound } from "./errors.js";
import { isOwner, type AuthUser } from "../auth/middleware.js";

/** Customers who are not in any active group on the given line (or any group if no line). */
export function ungroupedContact(waPhoneNumberId?: string | null): Prisma.ContactWhereInput {
  if (waPhoneNumberId) {
    return {
      memberships: {
        none: {
          archivedAt: null,
          group: {
            archivedAt: null,
            OR: [{ waPhoneNumberId }, { waPhoneNumberId: null }],
          },
        },
      },
    };
  }
  return { memberships: { none: { group: { archivedAt: null } } } };
}

export function primaryPhoneNumberId(): string {
  return config.WA_PHONE_NUMBER_ID || "default";
}

/**
 * Strict server-enforced WhatsApp phone line access.
 * - OWNER: `null` (access to ALL organizational WhatsApp numbers).
 * - ADMIN & STAFF: ONLY explicitly assigned active WaPhoneLine.phoneNumberId values.
 *   Never silently includes a default company line.
 */
export async function allowedWaPhoneNumberIds(user: AuthUser): Promise<string[] | null> {
  if (isOwner(user)) return null;
  const rows = await prisma.userWaAccess.findMany({
    where: { userId: user.id, line: { isActive: true } },
    select: { line: { select: { phoneNumberId: true } } },
  });
  return rows.map((r) => r.line.phoneNumberId);
}

/**
 * Revalidate that a user is allowed to access/operate on a specific WhatsApp phoneNumberId.
 * Always queries the database — never trusts stale JWTs.
 */
export async function assertUserHasLineAccess(user: AuthUser, phoneNumberId: string): Promise<void> {
  if (isOwner(user)) return;
  const allowed = await allowedWaPhoneNumberIds(user);
  if (!allowed || !allowed.includes(phoneNumberId)) {
    throw forbidden("You do not have access to this WhatsApp business number");
  }
}

/**
 * Resolve which phoneNumberId(s) a list/query endpoint should filter to.
 * - If `requestedPhoneId` is specified: validates user access (403 if denied) and returns `[requestedPhoneId]`.
 * - If omitted:
 *   - OWNER: returns `null` (all lines) when `allForOwner` is true, or `[firstActiveLine]` otherwise.
 *   - ADMIN / STAFF: returns their explicit `allowedWaPhoneNumberIds` (possibly `[]` -> empty results).
 */
export async function resolveQueryPhoneIds(
  user: AuthUser,
  requestedPhoneId?: string | null,
  options?: { singleDefault?: boolean },
): Promise<string[] | null> {
  const allowed = await allowedWaPhoneNumberIds(user);
  if (requestedPhoneId) {
    if (allowed !== null && !allowed.includes(requestedPhoneId)) {
      throw forbidden("You do not have access to this WhatsApp business number");
    }
    return [requestedPhoneId];
  }
  if (allowed === null) {
    if (options?.singleDefault) {
      const first = await prisma.waPhoneLine.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: "asc" },
        select: { phoneNumberId: true },
      });
      return [first?.phoneNumberId ?? primaryPhoneNumberId()];
    }
    return null;
  }
  if (options?.singleDefault && allowed.length > 0) {
    return [allowed[0]];
  }
  return allowed;
}

/**
 * Resolve a single authorized phoneNumberId for creating a resource (chat, group, community).
 * Throws 403 if user has no assigned lines or does not have access to the requested line.
 */
export async function resolveRequiredPhoneId(
  user: AuthUser,
  requestedPhoneId?: string | null,
): Promise<string> {
  const allowed = await allowedWaPhoneNumberIds(user);
  if (requestedPhoneId) {
    if (allowed !== null && !allowed.includes(requestedPhoneId)) {
      throw forbidden("You do not have access to this WhatsApp business number");
    }
    return requestedPhoneId;
  }
  if (allowed === null) {
    const first = await prisma.waPhoneLine.findFirst({
      where: { isActive: true },
      orderBy: { createdAt: "asc" },
      select: { phoneNumberId: true },
    });
    return first?.phoneNumberId ?? primaryPhoneNumberId();
  }
  if (allowed.length === 0) {
    throw forbidden("No WhatsApp business number is assigned to your account");
  }
  return allowed[0];
}

/** Build Prisma filter for a nullable waPhoneNumberId column (Group, GroupFolder). */
export function lineFilterForNullable(
  phoneIds: string[] | null,
): Prisma.GroupWhereInput {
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

/**
 * Group visibility scope:
 * - OWNER: all groups across all organizational WhatsApp numbers.
 * - ADMIN: groups on their assigned WhatsApp numbers.
 * - STAFF: groups they created OR are explicitly assigned via GroupAccess, AND on their assigned numbers.
 */
export function groupScope(
  user: AuthUser,
  phoneIds?: string[] | null,
): Prisma.GroupWhereInput {
  if (isOwner(user)) {
    return phoneIds ? lineFilterForNullable(phoneIds) : {};
  }
  const lineWhere = phoneIds !== undefined ? lineFilterForNullable(phoneIds) : {};
  if (user.role === "ADMIN") {
    return lineWhere;
  }
  return {
    AND: [
      {
        OR: [
          { createdById: user.id },
          { access: { some: { userId: user.id } } },
        ],
      },
      lineWhere,
    ],
  };
}

/** Scope when Owner oversees a specific staff member's groups. */
export function groupScopeForStaffId(staffId: string, phoneIds?: string[] | null): Prisma.GroupWhereInput {
  const lineWhere = phoneIds !== undefined ? lineFilterForNullable(phoneIds) : {};
  return {
    AND: [
      {
        OR: [
          { createdById: staffId },
          { access: { some: { userId: staffId } } },
        ],
      },
      lineWhere,
    ],
  };
}

/**
 * Strict contact visibility scope:
 * - OWNER: all contacts (optionally filtered to a specific line's conversations/groups).
 * - ADMIN: contacts with conversations or group memberships on their assigned lines, or created by them.
 * - STAFF: contacts in their accessible groups, or ungrouped contacts with a conversation on their assigned lines,
 *   or contacts they saved (scoped to their assigned lines). Never reveals contacts on unassigned lines.
 */
export function contactScope(
  user: AuthUser,
  phoneIds?: string[] | null,
): Prisma.ContactWhereInput {
  if (isOwner(user)) {
    if (phoneIds && phoneIds.length > 0) {
      return {
        OR: [
          { conversations: { some: { waPhoneNumberId: { in: phoneIds } } } },
          { memberships: { some: { group: lineFilterForNullable(phoneIds) } } },
          { conversations: { none: {} } },
        ],
      };
    }
    return {};
  }
  if (!phoneIds || phoneIds.length === 0) {
    return { id: "__none__" };
  }
  if (user.role === "ADMIN") {
    return {
      OR: [
        { conversations: { some: { waPhoneNumberId: { in: phoneIds } } } },
        { memberships: { some: { group: lineFilterForNullable(phoneIds) } } },
        { createdById: user.id },
      ],
    };
  }
  return contactScopeForStaffId(user.id, phoneIds);
}

/** Scope used for STAFF (or when Owner oversees a specific staff member). */
export function contactScopeForStaffId(
  staffId: string,
  phoneIds?: string[] | null,
): Prisma.ContactWhereInput {
  if (phoneIds && phoneIds.length === 0) return { id: "__none__" };
  const lineFilter = phoneIds ? { waPhoneNumberId: { in: phoneIds } } : {};
  const groupLine = phoneIds ? lineFilterForNullable(phoneIds) : {};
  return {
    OR: [
      { createdById: staffId },
      {
        memberships: {
          some: {
            group: {
              AND: [
                { OR: [{ createdById: staffId }, { access: { some: { userId: staffId } } }] },
                groupLine,
              ],
            },
          },
        },
      },
      {
        AND: [
          ungroupedContact(phoneIds?.length === 1 ? phoneIds[0] : undefined),
          { conversations: { some: lineFilter } },
        ],
      },
    ],
  };
}

/** Conversation scope enforcing both contact scope and line scope. */
export function conversationScope(
  user: AuthUser,
  phoneIds?: string[] | null,
): Prisma.ConversationWhereInput {
  if (isOwner(user)) return {};
  if (phoneIds && phoneIds.length === 0) return { id: "__none__" };
  if (user.role === "ADMIN") return {};
  return { contact: contactScopeForStaffId(user.id, phoneIds) };
}

export function withWaPhoneFilter(
  scope: Prisma.ConversationWhereInput,
  phoneIds: string[] | null,
  fallbackPhoneId?: string,
): Prisma.ConversationWhereInput {
  if (phoneIds === null) {
    return fallbackPhoneId ? { ...scope, waPhoneNumberId: fallbackPhoneId } : scope;
  }
  if (!phoneIds.length) {
    return { ...scope, id: "__none__" };
  }
  return { ...scope, waPhoneNumberId: { in: phoneIds } };
}

export async function getAccessibleGroup(user: AuthUser, groupId: string) {
  const phoneIds = await allowedWaPhoneNumberIds(user);
  const group = await prisma.group.findFirst({
    where: { id: groupId, ...groupScope(user, phoneIds) },
  });
  if (!group) throw notFound("Group not found");
  return group;
}

export async function getAccessibleConversation(user: AuthUser, conversationId: string) {
  const phoneIds = await allowedWaPhoneNumberIds(user);
  const conversation = await prisma.conversation.findFirst({
    where: withWaPhoneFilter({ id: conversationId, ...conversationScope(user, phoneIds) }, phoneIds),
    include: { contact: true },
  });
  if (!conversation) throw notFound("Conversation not found");
  return conversation;
}
