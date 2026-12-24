import { Router } from "express";
import bcrypt from "bcryptjs";
import { navigation } from "../auth/templatePermissions.js";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { unauthorized } from "../lib/errors.js";
import { audit } from "../lib/audit.js";
import { currentUser, requireAuth } from "../auth/middleware.js";
import {
  createSession,
  revokeAllSessions,
  revokeSession,
  rotateSession,
  signAccessToken,
} from "../auth/tokens.js";

export const authRouter = Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many login attempts. Try again in 15 minutes." },
});

const refreshLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 60,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many token refresh attempts. Try again later." },
});

// Compared against when the email doesn't exist so response time doesn't reveal valid accounts.
const DUMMY_HASH = bcrypt.hashSync("dummy-password-for-timing", 12);

export const passwordSchema = z
  .string()
  .min(10, "Password must be at least 10 characters")
  .max(128)
  .regex(/[A-Za-z]/, "Password must contain a letter")
  .regex(/\d/, "Password must contain a number");

const publicUser = async (u: ReturnType<typeof currentUser>) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  ...await navigation(u),
});

authRouter.post("/login", loginLimiter, async (req, res) => {
  const { email, password } = z
    .object({ email: z.string().email().toLowerCase(), password: z.string().min(1).max(128) })
    .parse(req.body);

  const user = await prisma.user.findUnique({ where: { email } });
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok || !user.isActive || user.offboardedAt) {
    await audit(req, "auth.login_failed", undefined, { email });
    throw unauthorized("Invalid email or password");
  }

  const refreshToken = await createSession(user.id, req.get("user-agent"), req.ip);
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  req.user = { id: user.id, email: user.email, name: user.name, role: user.role };
  await audit(req, "auth.login", { type: "user", id: user.id });

  res.json({ accessToken: signAccessToken(user), refreshToken, user: await publicUser(user) });
});

authRouter.post("/refresh", refreshLimiter, async (req, res) => {
  const { refreshToken } = z.object({ refreshToken: z.string().min(20) }).parse(req.body);
  const result = await rotateSession(refreshToken, req.get("user-agent"), req.ip);
  res.json({
    accessToken: signAccessToken(result.user),
    refreshToken: result.refreshToken,
    user: await publicUser(result.user),
  });
});

authRouter.post("/logout", async (req, res) => {
  const { refreshToken } = z.object({ refreshToken: z.string().min(1) }).parse(req.body);
  await revokeSession(refreshToken);
  res.status(204).end();
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const user = currentUser(req);
  res.json({ user: await publicUser(user) });
});

authRouter.post("/change-password", requireAuth, async (req, res) => {
  const me = currentUser(req);
  const { currentPassword, newPassword } = z
    .object({ currentPassword: z.string().min(1), newPassword: passwordSchema })
    .parse(req.body);

  const user = await prisma.user.findUniqueOrThrow({ where: { id: me.id } });
  if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
    throw unauthorized("Current password is incorrect");
  }
  await prisma.user.update({
    where: { id: me.id },
    data: { passwordHash: await bcrypt.hash(newPassword, 12) },
  });
  await revokeAllSessions(me.id);
  await audit(req, "auth.password_changed", { type: "user", id: me.id });

  const refreshToken = await createSession(me.id, req.get("user-agent"), req.ip);
  res.json({ accessToken: signAccessToken(user), refreshToken });
});
