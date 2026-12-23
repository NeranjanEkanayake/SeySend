import { acquireSlot, recordCooldown } from "./templateBudget.js";
import { z } from "zod";
import { wabaId, enabled, submissionEnabled } from "../auth/templatePermissions.js";
import { config } from "../config.js";
import { logger } from "../lib/logger.js";
import {
  collectTemplates,
  GraphFailure,
  templateRequest,
  templateSchema,
  type CatalogTemplate,
} from "./catalog.js";
import { metaPayload, type Draft } from "./templateValidation.js";

const identifier = z.string().regex(/^\d{1,32}$/);
const response = z.object({
  id: identifier,
  status: z.string().regex(/^[A-Z_]{1,64}$/),
  category: z.string().optional(),
});
async function budget() {
  if (!enabled() || config.WA_DRY_RUN || !config.WA_ACCESS_TOKEN) throw new GraphFailure();
  return acquireSlot();
}
async function failed(err: unknown): Promise<never> {
  if (
    err instanceof GraphFailure &&
    (err.status === 429 || [4, 17, 32, 613, 80007, 80008].includes(err.code ?? 0))
  )
    await recordCooldown();
  throw err instanceof GraphFailure ? err : new GraphFailure();
}

type Snapshot = {
  items: CatalogTemplate[];
  at: Date;
  observedAt: Map<string, Date>;
  complete: boolean;
  startedAt: Date;
  completedAt: Date;
};
let cache: Snapshot | undefined;
let pending: Promise<Snapshot> | undefined;
export async function catalog(force = false): Promise<Snapshot> {
  if (!force && cache && Date.now() - cache.at.getTime() < 60_000) return cache;
  if (force && pending) await pending;
  const observedAt = new Map<string, Date>();
  let firstPageTime: Date | undefined;
  let pageTime: Date | undefined;
  pending ??= collectTemplates(
    true,
    async () => {
      pageTime = await budget();
      firstPageTime ??= pageTime;
    },
    (_key, id) => {
      if (id && pageTime) observedAt.set(id, pageTime);
    },
  )
    .then((items) => {
      if (
        items.some((t) => !identifier.safeParse(t.id).success) ||
        new Set(items.map((t) => t.id)).size !== items.length
      )
        throw new GraphFailure();
      const now = new Date();
      return (cache = {
        items,
        at: now,
        observedAt,
        complete: true,
        startedAt: firstPageTime ?? now,
        completedAt: pageTime ?? now,
      });
    })
    .catch((err) => {
      logger.warn({ cached: !!cached() }, "Template management catalog refresh failed");
      return failed(err);
    })
    .finally(() => {
      pending = undefined;
    });
  return pending;
}
export const cached = () => (cache && Date.now() - cache.at.getTime() < 15 * 60_000 ? cache : undefined);

export function rejection(item: CatalogTemplate) {
  const value = item.rejected_reason;
  return item.status === "REJECTED" && typeof value === "string" && /^[A-Z_]{1,80}$/.test(value)
    ? value
    : null;
}

// This function accepts only a candidate obtained from the server's WABA collection.
export async function confirmIdentity(item: CatalogTemplate, requireValidity = false) {
  await budget();
  try {
    const id = identifier.parse(item.id);
    const result = templateSchema.parse(
      await templateRequest(
        id +
          "?fields=id,name,language,category,status,components,rejected_reason,parameter_format" +
          (requireValidity ? ",message_send_ttl_seconds" : ""),
      ),
    );
    if (result.id !== id || item.name !== result.name || item.language !== result.language)
      throw new GraphFailure();
    return result;
  } catch (err) {
    return failed(err);
  }
}

/**
 * Inspect a template omitted from the WABA collection via direct Graph lookup.
 * - "deleted": Meta explicitly returned status === "DELETED".
 * - "present": Meta returned a valid non-DELETED status.
 * - "absent": Ambiguous not-found error (HTTP 404 or Graph code 100 / subcode 33);
 *   requires repeated time-separated confirmation before soft deletion.
 * - "uncertain": Permission/auth errors, invalid parameters, rate limits, 5xx,
 *   timeouts or malformed responses — never counted toward deletion.
 */
export async function verifyTemplateAbsent(
  metaId: string,
): Promise<"deleted" | "absent" | "present" | "uncertain"> {
  const parsedId = identifier.safeParse(metaId);
  if (!parsedId.success) return "uncertain";
  try {
    await budget();
  } catch {
    return "uncertain";
  }
  try {
    const raw = await templateRequest(parsedId.data + "?fields=id,status");
    const parsed = z.object({ id: identifier, status: z.string().min(1) }).safeParse(raw);
    if (!parsed.success || parsed.data.id !== parsedId.data) return "uncertain";
    return parsed.data.status === "DELETED" ? "deleted" : "present";
  } catch (err) {
    if (err instanceof GraphFailure) {
      if (err.status === 429 || [4, 17, 32, 613, 80007, 80008].includes(err.code ?? 0)) {
        await recordCooldown();
        return "uncertain";
      }
      if (
        err.status === 401 ||
        err.status === 403 ||
        err.code === 10 ||
        err.code === 190 ||
        (err.code !== undefined && err.code >= 200 && err.code < 300)
      ) {
        return "uncertain";
      }
      const isAmbiguousNotFound =
        (err.status === 404 &&
          (err.code === undefined || err.code === 100) &&
          (err.subcode === undefined || err.subcode === 33)) ||
        (err.status === 400 &&
          err.code === 100 &&
          (err.subcode === undefined || err.subcode === 33));
      if (isAmbiguousNotFound) return "absent";
    }
    return "uncertain";
  }
}

export async function createRemote(input: Draft, beforeSend: () => Promise<boolean>) {
  await budget();
  if (!submissionEnabled() || !(await beforeSend())) return null;
  try {
    return response.parse(await templateRequest(wabaId + "/message_templates", metaPayload(input)));
  } catch (err) {
    return failed(err);
  }
}
