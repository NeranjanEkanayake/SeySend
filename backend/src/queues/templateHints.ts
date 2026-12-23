import { randomUUID } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { z } from "zod";
import { hooksEnabled, wabaId } from "../auth/templatePermissions.js";

const event = z.object({
  event: z.string().regex(/^[A-Z_]{1,64}$/),
  message_template_id: z.union([z.number().positive().refine(Number.isInteger), z.string().regex(/^\d+$/)]),
  message_template_name: z.string().min(1).max(512),
  message_template_language: z.string().min(2).max(20),
});
let retry: NodeJS.Timeout | undefined;
async function persist() {
  const generation = randomUUID();
  try {
    await prisma.templateSyncHint.upsert({
      where: { wabaId },
      create: { wabaId, generation },
      update: { generation },
    });
  } catch {
    logger.warn("Template wake-up persistence delayed");
    // A single retry timer per WABA. A database outage must never stop
    // unrelated inbound messages being queued.
    retry ??= setTimeout(() => {
      retry = undefined;
      if (hooksEnabled()) void persist();
    }, 5000).unref();
  }
}
export async function pendingHint() {
  return (await prisma.templateSyncHint.findUnique({ where: { wabaId } }))?.generation;
}
export async function acknowledgeHint(generation: string) {
  await prisma.templateSyncHint.deleteMany({ where: { wabaId, generation } });
}

// Durable coalesced invalidation only. Never trust a webhook to link a remote ID
// or apply a status. A numeric ID is never used as a key, even if JSON rounded it.
export function signalTemplateChange(payload: unknown) {
  if (!hooksEnabled()) return;
  const envelope = z
    .object({ object: z.literal("whatsapp_business_account"), entry: z.array(z.unknown()) })
    .safeParse(payload);
  if (!envelope.success) return;
  for (const entry of envelope.data.entry) {
    const parsed = z.object({ id: z.literal(wabaId), changes: z.array(z.unknown()) }).safeParse(entry);
    if (!parsed.success) continue;
    for (const change of parsed.data.changes) {
      if (
        !z.object({ field: z.literal("message_template_status_update"), value: event }).safeParse(change)
          .success
      )
        continue;
      return persist();
    }
  }
}
