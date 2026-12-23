import { Redis } from "ioredis";
import { setTimeout as delay } from "node:timers/promises";
import { config } from "../config.js";
import { wabaId } from "../auth/templatePermissions.js";
import { GraphFailure } from "./catalog.js";
import { logger } from "../lib/logger.js";

// Shared API/worker pacing. No queue or messaging keys are touched.
const key = "templates:graph:{" + wabaId + "}";
const pickerVersionKey = "templates:picker-ver:{" + wabaId + "}";
let client: Redis | undefined;
function connection() {
  if (!client) {
    client = new Redis(config.REDIS_URL, {
      maxRetriesPerRequest: 1,
      commandTimeout: 1000,
      connectTimeout: 1000,
      autoResendUnfulfilledCommands: false,
    });
    client.on("error", () => {});
  }
  return client;
}
export function closeBudget() {
  client?.disconnect();
  client = undefined;
}
export async function bumpPickerCacheVersion(redis = connection()): Promise<void> {
  if (!wabaId) return;
  try {
    await redis.incr(pickerVersionKey);
    await redis.expire(pickerVersionKey, 86_400);
  } catch {
    logger.warn("Template picker cache invalidation signal skipped");
  }
}
export async function getPickerCacheVersion(redis = connection()): Promise<string | null> {
  if (!wabaId) return null;
  try {
    return await redis.get(pickerVersionKey);
  } catch {
    return null;
  }
}
const ABSENCE_TTL_SECONDS = 7 * 86_400;
const ABSENCE_MIN_SEPARATION_MS = 5 * 60_000;
const absenceKey = (metaId: string) => `templates:absent:{${wabaId}}:${metaId}`;

/**
 * Record an ambiguous absence for a template during a complete sync cycle.
 * Returns true only when the template has been observed absent across at least
 * two complete, time-separated sync cycles (>= 5 minutes apart).
 * Fails closed (returns false) if Redis is unavailable.
 */
export async function recordTemplateAbsence(
  metaId: string,
  observedAtMs: number,
  redis = connection(),
): Promise<boolean> {
  if (!wabaId) return false;
  const k = absenceKey(metaId);
  try {
    const existing = await redis.get(k);
    if (!existing) {
      await redis.set(k, String(observedAtMs), "EX", ABSENCE_TTL_SECONDS);
      return false;
    }
    const firstSeenMs = Number(existing);
    if (!Number.isFinite(firstSeenMs)) {
      await redis.set(k, String(observedAtMs), "EX", ABSENCE_TTL_SECONDS);
      return false;
    }
    if (observedAtMs - firstSeenMs >= ABSENCE_MIN_SEPARATION_MS) return true;
    await redis.expire(k, ABSENCE_TTL_SECONDS);
    return false;
  } catch {
    return false;
  }
}
export async function clearTemplateAbsence(metaId: string, redis = connection()): Promise<void> {
  if (!wabaId) return;
  try {
    await redis.del(absenceKey(metaId));
  } catch {
    // Best-effort cleanup; key expires automatically via TTL.
  }
}
let localPause = 0;
export async function recordCooldown(redis = connection()) {
  localPause = Date.now() + 60_000;
  try {
    await redis.set(key, "cooldown", "PX", 60_000);
  } catch {
    logger.warn("Template Graph cooldown could not be shared");
  }
}
export async function acquireSlot(redis = connection()) {
  const until = Date.now() + 3000;
  try {
    while (Date.now() < until && Date.now() >= localPause) {
      // Stamp the actual request slot with the same clock across API and
      // worker. A slower earlier response must not supersede a later read.
      const result = Number(
        await redis.eval(
          `
        if redis.call('SET',KEYS[1],'slot','PX',500,'NX') then
          local now = redis.call('TIME')
          return now[1]*1000 + math.floor(now[2]/1000)
        end
        return -math.max(1,redis.call('PTTL',KEYS[1]))
      `,
          1,
          key,
        ),
      );
      if (result > 0) return new Date(result);
      const wait = -result;
      if (!(wait > 0) || Date.now() + wait >= until) break;
      await delay(Math.max(10, wait));
    }
  } catch {
    throw new GraphFailure();
  }
  // Local contention is not a Meta 429 and must not extend the shared cooldown.
  throw new GraphFailure();
}
