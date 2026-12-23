import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { logger } from "../lib/logger.js";
import { config } from "../config.js";

export const templateSchema = z.looseObject({
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  language: z.string().min(1),
  category: z.string().min(1),
  status: z.string().min(1),
  components: z.array(
    z.looseObject({
      type: z.string(),
      text: z.string().optional(),
      format: z.string().optional(),
    }),
  ),
});
export type CatalogTemplate = z.infer<typeof templateSchema>;
const pageSchema = z.object({ data: z.array(z.unknown()).max(200), paging: z.unknown().optional() });
const pagingSchema = z
  .object({
    next: z.string().min(1).optional(),
    cursors: z.object({ after: z.string().optional() }).optional(),
  })
  .optional();

export class GraphFailure extends Error {
  constructor(
    readonly status = 0,
    readonly code?: number,
    readonly subcode?: number,
  ) {
    super("WhatsApp template request failed");
  }
}

/** Never propagate Graph bodies, URLs, access tokens or underlying fetch exceptions. */
export async function templateRequest(path: string, body?: object, timeout = 10_000): Promise<unknown> {
  try {
    const res = await fetch(`https://graph.facebook.com/${config.WA_GRAPH_VERSION}/${path}`, {
      headers: { Authorization: `Bearer ${config.WA_ACCESS_TOKEN}`, "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
    const json = await res.json().catch(() => {
      // Some upstream throttles return plain text. Keep the shared cooldown
      // even when the error has no Graph JSON envelope.
      throw new GraphFailure(res.status === 429 ? 429 : 0);
    });
    if (!res.ok || json?.error) {
      const code = json?.error?.code;
      const subcode = json?.error?.error_subcode;
      throw new GraphFailure(
        res.status,
        Number.isSafeInteger(code) ? code : undefined,
        Number.isSafeInteger(subcode) ? subcode : undefined,
      );
    }
    return json;
  } catch (err) {
    throw err instanceof GraphFailure ? err : new GraphFailure();
  }
}

// Rebuild each request from the configured WABA and opaque cursor. Never follow next URLs.
export type ObserveTemplate = (key: string, id?: string, approved?: CatalogTemplate) => void;
export async function collectTemplates(
  management = false,
  beforePage?: () => Promise<void>,
  observe?: ObserveTemplate,
) {
  const edge = `${config.WA_BUSINESS_ACCOUNT_ID}/message_templates`;
  const query = new URLSearchParams({
    fields:
      "id,name,language,status,category,components" + (management ? ",rejected_reason,parameter_format" : ""),
    limit: "200",
  });
  const seen = new Set<string>();
  const templates = new Map<string, CatalogTemplate>();
  const identities = new Map<string, string>();
  const excluded = new Set<string>();
  let malformed = 0;
  function exclude(key: string, id?: string) {
    excluded.add(key);
    templates.delete(key);
    observe?.(key, id);
  }
  const deadline = Date.now() + (management ? 90_000 : 30_000);
  for (let page = 0; page < 100; page++) {
    await beforePage?.();
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new GraphFailure();
    const parsed = pageSchema.safeParse(
      await templateRequest(edge + "?" + query.toString(), undefined, Math.min(10_000, remaining)),
    );
    if (!parsed.success) throw new GraphFailure();
    const { data } = parsed.data;
    for (const raw of data) {
      const entry = templateSchema.safeParse(raw);
      if (!entry.success || (management && !entry.data.id)) {
        if (management) throw new GraphFailure();
        malformed++;
        // Salvage each identifier independently, even when another field is invalid.
        const fields = z.record(z.string(), z.unknown()).safeParse(raw).data;
        const name = z.string().min(1).safeParse(fields?.name).data;
        const language = z.string().min(1).safeParse(fields?.language).data;
        const id = z.string().min(1).safeParse(fields?.id).data;
        if (name && language) exclude(JSON.stringify([name, language]), id);
        if (id) {
          exclude(identities.get(id) ?? "", id);
          identities.set(id, "");
        }
        continue;
      }
      const item = entry.data;
      const key = JSON.stringify([item.name, item.language]);
      observe?.(key, item.id, item.status === "APPROVED" ? item : undefined);
      const identity = item.id ? identities.get(item.id) : undefined;
      if (item.id && identity !== undefined && identity !== key) {
        exclude(identity, item.id);
        exclude(key, item.id);
      }
      if (item.id && identity === undefined) identities.set(item.id, key);
      const previous = templates.get(key);
      if (previous && !isDeepStrictEqual(previous, item)) exclude(key, item.id);
      if (excluded.has(key)) {
        if (management) throw new GraphFailure();
        continue;
      }
      templates.set(key, item);
    }
    // A page can contain only duplicates or malformed rows. The cursor,
    // deadline and page cap bound traversal even when the set does not grow.
    // Process observed withdrawals before rejecting bad pagination metadata.
    const metadata = pagingSchema.safeParse(parsed.data.paging);
    if (!metadata.success) throw new GraphFailure();
    const paging = metadata.data;
    if (!paging?.next) {
      // A wholly unusable result is not proof of an empty account. Let the
      // picker fall back within its original TTL, minus observed conflicts.
      if (!templates.size && (malformed || excluded.size)) throw new GraphFailure();
      if (malformed || excluded.size)
        logger.warn(
          { malformed, conflicts: excluded.size },
          "Skipped inconsistent WhatsApp template entries",
        );
      return [...templates.values()];
    }
    const after = paging.cursors?.after;
    if (!after || after.length > 4096 || /[\s\x00-\x1f]/.test(after) || seen.has(after))
      throw new GraphFailure();
    seen.add(after);
    query.set("after", after);
  }
  throw new GraphFailure();
}
