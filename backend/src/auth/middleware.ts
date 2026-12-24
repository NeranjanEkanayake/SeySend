import type { RequestHandler } from "express";
import type { Role, User } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { forbidden, unauthorized } from "../lib/errors.js";
import { verifyAccessToken } from "./tokens.js";

export type AuthUser = Pick<User, "id" | "email" | "name" | "role">;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export async function userFromAccessToken(token: string): Promise<AuthUser> {
  let claims;
  try {
    claims = verifyAccessToken(token);
  } catch {
    throw unauthorized("Invalid or expired token");
  }
  const user = await prisma.user.findUnique({
    where: { id: claims.sub },
    select: { id: true, email: true, name: true, role: true, isActive: true, offboardedAt: true },
  });
  if (!user || !user.isActive || user.offboardedAt) throw unauthorized("Account disabled");
  const { isActive: _ignored, offboardedAt: _offboarded, ...authUser } = user;
  return authUser;
}

export const requireAuth: RequestHandler = async (req, _res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) throw unauthorized();
  req.user = await userFromAccessToken(header.slice(7));
  next();
};

export const requireRole =
  (...roles: Role[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.user || !roles.includes(req.user.role)) throw forbidden();
    next();
  };

export const isManager = (user: AuthUser) => user.role === "OWNER" || user.role === "ADMIN";
export const isOwner = (user: AuthUser) => user.role === "OWNER";

export function currentUser(req: Express.Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}
