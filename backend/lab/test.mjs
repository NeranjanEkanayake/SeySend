import { setup, fail, login, api, ready, check } from "./setup.mjs";
import { messaging } from "./messaging.mjs";
import { management } from "./management.mjs";
import { enterprise } from "./enterprise.mjs";
import { createRedis } from "../src/lib/redis.ts";
import { prisma } from "../src/lib/prisma.ts";
import assert from "node:assert/strict";
try {
  const verifyHistory = await setup();
  await import("../src/server.ts");
  await import("../src/worker.ts");
  await ready();
  const ownerSession = await login("OWNER");
  assert(!ownerSession.user.templateManagement);
  const owner = (await api("/auth/refresh", null, { refreshToken: ownerSession.refreshToken })).accessToken;
  const staff = (await login("STAFF")).accessToken;
  const admin = (await login("ADMIN")).accessToken;
  await api("/template-management", owner, null, 404);
  check("all three logins, session refresh and disabled module");
  await messaging({ owner, staff, admin });
  await management({ owner, staff, admin });
  await enterprise({ owner });
  await verifyHistory();
  const redis = createRedis();
  const info = await redis.info("memory");
  console.log("Redis used memory MiB:", Number(info.match(/used_memory:(\d+)/)[1]) / 1048576);
  await redis.quit();
  const [db] = await prisma.$queryRawUnsafe("SELECT pg_database_size(current_database())::int as bytes");
  console.log("PostgreSQL database MiB:", db.bytes / 1048576);
  console.log("Node lab process peak RSS MiB:", Math.round(process.resourceUsage().maxRSS / 1024));
  process.exit(0);
} catch (e) {
  fail(e);
}
