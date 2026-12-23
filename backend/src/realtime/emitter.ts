import { Emitter } from "@socket.io/redis-emitter";
import { prisma } from "../lib/prisma.js";
import { createRedis } from "../lib/redis.js";

/** Works from both the API and the worker process; delivered via the Socket.IO Redis adapter. */
export const emitter = new Emitter(createRedis());

export const MANAGERS_ROOM = "managers";
/** Every signed-in user. Ungrouped customer chats are company-wide. */
export const COMPANY_ROOM = "company";
export const userRoom = (userId: string) => `user:${userId}`;

/** Owners/admins, group owners, and — when the customer is in no group — every staff member. */
export async function contactAudience(
  contactId: string,
): Promise<{ rooms: string[]; sharedInbox: boolean }> {
  const groups = await prisma.group.findMany({
    where: { archivedAt: null, members: { some: { contactId } } },
    select: { createdById: true },
    distinct: ["createdById"],
  });
  const sharedInbox = groups.length === 0;
  const rooms = [MANAGERS_ROOM, ...groups.map((g) => userRoom(g.createdById))];
  if (sharedInbox) rooms.push(COMPANY_ROOM);
  return { rooms, sharedInbox };
}

export async function roomsForContact(contactId: string): Promise<string[]> {
  return (await contactAudience(contactId)).rooms;
}

export function emitTo(rooms: string[], event: string, payload: unknown): void {
  if (!rooms.length) return;
  emitter.to(rooms).emit(event, payload);
}

export function disconnectUser(userId: string): void {
  emitter.in(userRoom(userId)).disconnectSockets(true);
}
