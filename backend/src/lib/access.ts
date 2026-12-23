import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { config } from "../config.js";
import { notFound } from "./errors.js";
import { isManager, type AuthUser } from "../auth/middleware.js";

/** Customers who are not in any active group. Their chats belong in the shared Inbox. */
export function ungroupedContact(): Prisma.ContactWhereInput {
  return { memberships: { none: { group: { archivedAt: null } } } };
}

function companyPhoneNumberId(): string {
  return config.WA_PHONE_NUMBER_ID || "default";
}

/** Owners and admins see every group; staff only see groups they created. */
export function groupScope(user: AuthUser): Prisma.GroupWhereInput {
  return isManager(user) ? {} : { createdById: user.id };
}

/** Scope when a manager oversees a specific staff member's groups. */
export function groupScopeForStaffId(staffId: string): Prisma.GroupWhereInput {
  return { createdById: staffId };
}

/**
 * Staff can see a contact if they saved it, it is in a group they created,
 * or it is not in any group yet (the shared inbox).
 * Owners/admins see every contact.
 */
export function contactScope(user: AuthUser): Prisma.ContactWhereInput {
  if (isManager(user)) return {};
  return contactScopeForStaffId(user.id);
}

/** Scope used when a manager oversees a specific staff member's work. */
export function contactScopeForStaffId(staffId: string): Prisma.ContactWhereInput {
  return {
    OR: [
      { createdById: staffId },
      { memberships: { some: { group: { createdById: staffId } } } },
      ungroupedContact(),
    ],
  };
}

/** Staff can open a 1:1 chat for contacts in their scope, including people not in a group yet. */
export function conversationScope(user: AuthUser): Prisma.ConversationWhereInput {
  if (isManager(user)) return {};
  return { contact: contactScope(user) };
}

/**
 * Phone lines this user may use. Managers get `null` (all lines).
 * Staff always include the company line, plus any extra lines assigned to them.
 */
export async function allowedWaPhoneNumberIds(user: AuthUser): Promise<string[] | null> {
  if (isManager(user)) return null;
  const rows = await prisma.userWaAccess.findMany({
    where: { userId: user.id, line: { isActive: true } },
    select: { line: { select: { phoneNumberId: true } } },
  });
  // Always include the company line so staff see the same ungrouped inbox as the owner.
  const ids = new Set(rows.map((r) => r.line.phoneNumberId));
  ids.add(companyPhoneNumberId());
  return [...ids];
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
  const group = await prisma.group.findFirst({ where: { id: groupId, ...groupScope(user) } });
  if (!group) throw notFound("Group not found");
  return group;
}

export async function getAccessibleConversation(user: AuthUser, conversationId: string) {
  const phoneIds = await allowedWaPhoneNumberIds(user);
  const conversation = await prisma.conversation.findFirst({
    where: withWaPhoneFilter({ id: conversationId, ...conversationScope(user) }, phoneIds),
    include: { contact: true },
  });
  if (!conversation) throw notFound("Conversation not found");
  return conversation;
}
