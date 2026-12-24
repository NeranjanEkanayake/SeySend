import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import type { Role, User } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { unauthorized } from "../lib/errors.js";

export interface AccessClaims {
  sub: string;
  role: Role;
}

export function signAccessToken(user: Pick<User, "id" | "role">): string {
  return jwt.sign({ role: user.role } satisfies Omit<AccessClaims, "sub">, config.JWT_ACCESS_SECRET, {
    subject: user.id,
    expiresIn: `${config.ACCESS_TOKEN_TTL_MIN}m`,
    algorithm: "HS256",
  });
}

export function verifyAccessToken(token: string): AccessClaims {
  const payload = jwt.verify(token, config.JWT_ACCESS_SECRET, { algorithms: ["HS256"] });
  if (typeof payload === "string" || !payload.sub) throw unauthorized();
  return { sub: payload.sub, role: payload.role as Role };
}

const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

export async function createSession(userId: string, userAgent?: string, ip?: string) {
  const refreshToken = crypto.randomBytes(48).toString("base64url");
  await prisma.session.create({
    data: {
      userId,
      refreshTokenHash: hashToken(refreshToken),
      expiresAt: new Date(Date.now() + config.REFRESH_TOKEN_TTL_DAYS * 86_400_000),
      userAgent: userAgent?.slice(0, 255),
      ip,
    },
  });
  return refreshToken;
}

/**
 * Exchanges a refresh token for a new one (rotation). Presenting an already-rotated
 * token is treated as theft and revokes every session of that user.
 */
export async function rotateSession(refreshToken: string, userAgent?: string, ip?: string) {
  const session = await prisma.session.findUnique({
    where: { refreshTokenHash: hashToken(refreshToken) },
    include: { user: true },
  });
  if (!session) throw unauthorized("Invalid session");

  if (session.revokedAt) {
    await prisma.session.updateMany({
      where: { userId: session.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    throw unauthorized("Session reuse detected");
  }
  if (session.expiresAt < new Date() || !session.user.isActive || session.user.offboardedAt) {
    throw unauthorized("Session expired");
  }

  await prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
  const newRefreshToken = await createSession(session.userId, userAgent, ip);
  return { user: session.user, refreshToken: newRefreshToken };
}

export async function revokeSession(refreshToken: string) {
  await prisma.session.updateMany({
    where: { refreshTokenHash: hashToken(refreshToken), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function revokeAllSessions(userId: string) {
  await prisma.session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/**
 * Signed links so <img>/<audio> tags can load private media without Authorization headers.
 * 24h keeps open chats usable; still short enough that leaked URLs expire.
 * Capability URL — treat as secret; Referrer-Policy should be no-referrer on clients.
 */
export function signMediaToken(messageOrBroadcastId: string, kind: "message" | "broadcast"): string {
  return jwt.sign({ k: kind }, config.JWT_MEDIA_SECRET, {
    subject: messageOrBroadcastId,
    expiresIn: "24h",
    algorithm: "HS256",
  });
}

export function verifyMediaToken(token: string): { id: string; kind: "message" | "broadcast" } {
  const payload = jwt.verify(token, config.JWT_MEDIA_SECRET, { algorithms: ["HS256"] });
  if (typeof payload === "string" || !payload.sub || !payload.k) throw unauthorized();
  return { id: payload.sub, kind: payload.k };
}

export interface UploadClaims {
  key: string;
  mime: string;
  filename: string;
  size: number;
}

/** Proves a stored file was uploaded by this user, so clients can't reference arbitrary bucket keys. */
export function signUploadToken(userId: string, file: UploadClaims): string {
  return jwt.sign({ up: file }, config.JWT_MEDIA_SECRET, {
    subject: userId,
    expiresIn: "6h",
    algorithm: "HS256",
  });
}

export function verifyUploadToken(userId: string, token: string): UploadClaims {
  const payload = jwt.verify(token, config.JWT_MEDIA_SECRET, { algorithms: ["HS256"] });
  if (typeof payload === "string" || payload.sub !== userId || !payload.up) {
    throw unauthorized("Invalid upload");
  }
  return payload.up as UploadClaims;
}
