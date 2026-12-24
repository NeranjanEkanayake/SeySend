import crypto from "node:crypto";
import { collectTemplates, type ObserveTemplate } from "./catalog.js";
import { config } from "../config.js";
import { logger } from "../lib/logger.js";
import { resolveLineForSend } from "../lib/waLines.js";

const GRAPH = `https://graph.facebook.com/${config.WA_GRAPH_VERSION}`;

/** Cloud API error codes worth retrying (throttling / transient). */
const RETRYABLE_CODES = new Set([1, 2, 4, 80007, 130429, 131000, 131048, 131056, 133004]);

export class WhatsAppApiError extends Error {
  constructor(
    message: string,
    public code: number | undefined,
    public httpStatus: number,
    public details?: unknown,
  ) {
    super(message);
  }

  get retryable(): boolean {
    return this.httpStatus >= 500 || this.httpStatus === 429 || RETRYABLE_CODES.has(this.code ?? -1);
  }
}

async function graph<T>(path: string, init: RequestInit = {}, accessToken?: string): Promise<T> {
  const token = accessToken || config.WA_ACCESS_TOKEN;
  const res = await fetch(`${GRAPH}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const err = json?.error ?? {};
    throw new WhatsAppApiError(
      err.error_data?.details ?? err.message ?? `Graph API error ${res.status}`,
      err.code,
      res.status,
      err,
    );
  }
  return json as T;
}

export type OutboundPayload =
  | { type: "text"; text: string }
  | { type: "image" | "video"; mediaId: string; caption?: string }
  | { type: "audio"; mediaId: string }
  | { type: "document"; mediaId: string; filename?: string; caption?: string }
  | { type: "template"; name: string; language: string; bodyParams?: string[] };

function toGraphBody(to: string, p: OutboundPayload) {
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to };
  switch (p.type) {
    case "text":
      return { ...base, type: "text", text: { body: p.text, preview_url: true } };
    case "image":
    case "video":
      return { ...base, type: p.type, [p.type]: { id: p.mediaId, caption: p.caption } };
    case "audio":
      return { ...base, type: "audio", audio: { id: p.mediaId } };
    case "document":
      return {
        ...base,
        type: "document",
        document: { id: p.mediaId, filename: p.filename, caption: p.caption },
      };
    case "template":
      return {
        ...base,
        type: "template",
        template: {
          name: p.name,
          language: { code: p.language },
          components: p.bodyParams?.length
            ? [{ type: "body", parameters: p.bodyParams.map((text) => ({ type: "text", text })) }]
            : undefined,
        },
      };
  }
}

export async function sendMessage(
  to: string,
  payload: OutboundPayload,
  phoneNumberId?: string,
): Promise<string> {
  const targetPhoneId = phoneNumberId || config.WA_PHONE_NUMBER_ID;
  const creds = phoneNumberId
    ? await resolveLineForSend(phoneNumberId)
    : { phoneNumberId: targetPhoneId, accessToken: config.WA_ACCESS_TOKEN };
  if (config.WA_DRY_RUN) {
    logger.info({ to, type: payload.type, phoneNumberId: creds.phoneNumberId }, "[WA_DRY_RUN] send");
    return `wamid.DRYRUN.${crypto.randomUUID()}`;
  }
  const res = await graph<{ messages: { id: string }[] }>(
    `/${creds.phoneNumberId}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(toGraphBody(to, payload)),
    },
    creds.accessToken,
  );
  return res.messages[0].id;
}

/** Uploads a file to WhatsApp and returns a media ID (valid ~30 days, reusable across recipients). */
export async function uploadMedia(
  buffer: Buffer,
  mime: string,
  filename: string,
  phoneNumberId?: string,
): Promise<string> {
  const targetPhoneId = phoneNumberId || config.WA_PHONE_NUMBER_ID;
  const creds = phoneNumberId
    ? await resolveLineForSend(phoneNumberId)
    : { phoneNumberId: targetPhoneId, accessToken: config.WA_ACCESS_TOKEN };
  if (config.WA_DRY_RUN) return `DRYRUN_MEDIA_${crypto.randomUUID()}`;
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", mime);
  form.append("file", new Blob([new Uint8Array(buffer)], { type: mime }), filename);
  const res = await graph<{ id: string }>(
    `/${creds.phoneNumberId}/media`,
    {
      method: "POST",
      body: form,
    },
    creds.accessToken,
  );
  return res.id;
}

/** Downloads media sent by a WhatsApp user (IDs from webhooks expire after ~7 days). */
export async function downloadMedia(
  mediaId: string,
  phoneNumberId?: string,
): Promise<{ buffer: Buffer; mime: string }> {
  const creds = phoneNumberId
    ? await resolveLineForSend(phoneNumberId)
    : { phoneNumberId: config.WA_PHONE_NUMBER_ID, accessToken: config.WA_ACCESS_TOKEN };
  const info = await graph<{ url: string; mime_type: string }>(`/${mediaId}`, {}, creds.accessToken);
  const res = await fetch(info.url, { headers: { Authorization: `Bearer ${creds.accessToken}` } });
  if (!res.ok) throw new WhatsAppApiError(`Media download failed`, undefined, res.status);
  return { buffer: Buffer.from(await res.arrayBuffer()), mime: info.mime_type };
}

export async function markAsRead(waMessageId: string, phoneNumberId?: string): Promise<void> {
  if (config.WA_DRY_RUN) return;
  const targetPhoneId = phoneNumberId || config.WA_PHONE_NUMBER_ID;
  const creds = phoneNumberId
    ? await resolveLineForSend(phoneNumberId)
    : { phoneNumberId: targetPhoneId, accessToken: config.WA_ACCESS_TOKEN };
  await graph(
    `/${creds.phoneNumberId}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: waMessageId }),
    },
    creds.accessToken,
  );
}

export interface WaTemplate {
  id?: string;
  name: string;
  language: string;
  status: string;
  category: string;
  components: { type: string; text?: string; format?: string }[];
}

export async function listTemplates(observe?: ObserveTemplate): Promise<WaTemplate[]> {
  if (config.WA_DRY_RUN) {
    return [
      {
        name: "hello_world",
        language: "en_US",
        status: "APPROVED",
        category: "UTILITY",
        components: [{ type: "BODY", text: "Hello World" }],
      },
    ];
  }
  return (await collectTemplates(false, undefined, observe)).filter((t) => t.status === "APPROVED");
}

export function verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | undefined): boolean {
  // Never skip verification in production — a mis-set DRY_RUN must not accept forged webhooks.
  if (!config.WA_APP_SECRET) {
    return config.NODE_ENV !== "production" && config.WA_DRY_RUN;
  }
  if (!signatureHeader?.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", config.WA_APP_SECRET).update(rawBody).digest();
  const received = Buffer.from(signatureHeader.slice(7), "hex");
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}
