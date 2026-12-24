import { Emitter } from "@socket.io/redis-emitter";
import { prisma } from "../lib/prisma.js";
import { createRedis } from "../lib/redis.js";

/** Works from both the API and the worker process; delivered via the Socket.IO Redis adapter. */
export const emitter = new Emitter(createRedis());

/** Only OWNER sockets join this room (full organizational visibility). */
export const OWNERS_ROOM = "owners";
/** Backwards-compatible alias kept for owner broadcasts. */
export const MANAGERS_ROOM = OWNERS_ROOM;
export const userRoom = (userId: string) => `user:${userId}`;
export const lineRoom = (phoneNumberId: string) => `line:${phoneNumberId}`;

/**
 * Compute exact authorized Socket.IO rooms for a contact event on a specific WhatsApp number.
 * - OWNERs always receive via OWNERS_ROOM.
 * - ADMINs & STAFF receive ONLY if they have explicit UserWaAccess to `waPhoneNumberId`
 *   AND (if the contact belongs to active groups on this line) have group access / Admin role.
 * Never broadcasts across unauthorized numbers.
 */
export async function contactAudience(
  contactId: string,
  waPhoneNumberId?: string,
): Promise<{ rooms: string[]; sharedInbox: boolean }> {
  const lineUsers = waPhoneNumberId
    ? await prisma.userWaAccess.findMany({
        where: {
          line: { phoneNumberId: waPhoneNumberId, isActive: true },
          user: { isActive: true, offboardedAt: null },
        },
        select: { userId: true, user: { select: { role: true } } },
      })
    : [];

  const authorizedLineUserIds = new Set(lineUsers.map((u) => u.userId));
  const authorizedAdminIds = lineUsers.filter((u) => u.user.role === "ADMIN").map((u) => u.userId);

  const groups = await prisma.group.findMany({
    where: {
      archivedAt: null,
      ...(waPhoneNumberId
        ? { OR: [{ waPhoneNumberId }, { waPhoneNumberId: null }] }
        : {}),
      members: { some: { contactId, archivedAt: null } },
    },
    select: {
      createdById: true,
      access: { select: { userId: true } },
    },
  });

  const sharedInbox = groups.length === 0;
  const rooms = new Set<string>([OWNERS_ROOM]);

  if (sharedInbox) {
    // Ungrouped contact on this line: notify only users explicitly assigned to this line.
    for (const uid of authorizedLineUserIds) rooms.add(userRoom(uid));
  } else {
    // Grouped contact: notify Admins assigned to this line + group creators/assignees assigned to this line.
    for (const adminId of authorizedAdminIds) rooms.add(userRoom(adminId));
    for (const g of groups) {
      if (!waPhoneNumberId || authorizedLineUserIds.has(g.createdById)) {
        rooms.add(userRoom(g.createdById));
      }
      for (const a of g.access) {
        if (!waPhoneNumberId || authorizedLineUserIds.has(a.userId)) {
          rooms.add(userRoom(a.userId));
        }
      }
    }
  }

  return { rooms: [...rooms], sharedInbox };
}

export async function roomsForContact(contactId: string, waPhoneNumberId?: string): Promise<string[]> {
  return (await contactAudience(contactId, waPhoneNumberId)).rooms;
}

export function emitTo(rooms: string[], event: string, payload: unknown): void {
  if (!rooms.length) return;
  emitter.to(rooms).emit(event, payload);
}

export function disconnectUser(userId: string): void {
  emitter.in(userRoom(userId)).disconnectSockets(true);
}
