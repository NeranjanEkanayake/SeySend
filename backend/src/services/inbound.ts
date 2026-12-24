import type { MessageStatus, MessageType } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { buildMediaKey, putObject } from "../lib/storage.js";
import { serializeConversation, serializeMessage } from "../lib/serialize.js";
import { inboundMediaQueue } from "../queues/index.js";
import { contactAudience, emitTo, roomsForContact } from "../realtime/emitter.js";
import { downloadMedia } from "../whatsapp/client.js";
import { normalizePhone } from "../lib/phone.js";
import { getOrCreateConversation } from "./conversations.js";
import { onBroadcastDeliveryFailed } from "./broadcasts.js";

/* Minimal shapes of the Cloud API webhook payload we rely on. */
interface WaSharedContact {
  name?: { formatted_name?: string; first_name?: string; last_name?: string };
  org?: { company?: string };
  phones?: { phone?: string; wa_id?: string; type?: string }[];
  emails?: { email?: string; type?: string }[];
}
interface WaReferral {
  source_url?: string;
  source_type?: string;
  source_id?: string;
  headline?: string;
  body?: string;
  media_type?: string;
  image_url?: string;
  video_url?: string;
  thumbnail_url?: string;
  ctwa_clid?: string;
}
interface WaInboundError {
  code?: number;
  title?: string;
  message?: string;
  error_data?: { details?: string };
}
interface WaInboundMessage {
  from: string;
  id: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  image?: WaMedia;
  audio?: WaMedia & { voice?: boolean };
  video?: WaMedia;
  document?: WaMedia & { filename?: string };
  sticker?: WaMedia;
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  button?: { text: string; payload?: string };
  interactive?: {
    type?: string;
    button_reply?: { title: string; id?: string };
    list_reply?: { title: string; id?: string; description?: string };
    nfm_reply?: { name?: string; body?: string; response_json?: string };
  };
  reaction?: { emoji?: string };
  /** Shared contact cards from WhatsApp. */
  contacts?: WaSharedContact[];
  /** User / Meta system notices (identity change, etc.). Body is often in `system.body`. */
  system?: { body?: string; type?: string; identity?: string; wa_id?: string };
  /** Catalog / order messages. */
  order?: {
    catalog_id?: string;
    text?: string;
    product_items?: { product_retailer_id?: string; quantity?: number; item_price?: number; currency?: string }[];
  };
  /**
   * Click-to-WhatsApp / Facebook & Instagram ads entry (CTWA).
   * Present when the customer opens chat from a marketing campaign.
   */
  referral?: WaReferral;
  /**
   * Meta sends this for content the Cloud API cannot expose (common for
   * Facebook / WhatsApp verification OTPs → error 131051, no code in payload).
   */
  errors?: WaInboundError[];
  unsupported?: { type?: string };
}
interface WaMedia {
  id: string;
  mime_type?: string;
  caption?: string;
}
interface WaStatus {
  id: string;
  status: "sent" | "delivered" | "read" | "failed";
  errors?: { code: number; title?: string; message?: string; error_data?: { details?: string } }[];
}
interface WaWebhookPayload {
  object?: string;
  entry?: {
    id?: string;
    changes?: {
      field: string;
      value: {
        metadata?: { phone_number_id?: string };
        contacts?: { wa_id: string; profile?: { name?: string } }[];
        messages?: WaInboundMessage[];
        statuses?: WaStatus[];
      };
    }[];
  }[];
}

const OPT_OUT = new Set(["STOP", "UNSUBSCRIBE", "STOP ALL"]);
const OPT_IN = new Set(["START", "SUBSCRIBE"]);

function formatSharedContacts(contacts: WaSharedContact[]): string {
  const blocks = contacts.map((c, i) => {
    const name =
      c.name?.formatted_name ||
      [c.name?.first_name, c.name?.last_name].filter(Boolean).join(" ") ||
      `Contact ${i + 1}`;
    const lines = [`📇 ${name}`];
    if (c.org?.company) lines.push(`Company: ${c.org.company}`);
    for (const p of c.phones ?? []) {
      const num = p.phone || (p.wa_id ? `+${p.wa_id}` : "");
      if (num) lines.push(`Phone${p.type ? ` (${p.type})` : ""}: ${num}`);
    }
    for (const e of c.emails ?? []) {
      if (e.email) lines.push(`Email${e.type ? ` (${e.type})` : ""}: ${e.email}`);
    }
    return lines.join("\n");
  });
  const header = contacts.length === 1 ? "Shared contact" : `Shared ${contacts.length} contacts`;
  return `${header}\n\n${blocks.join("\n\n")}`;
}

function formatReferral(r: WaReferral): string {
  const source =
    r.source_type === "ad"
      ? "Facebook/Instagram ad"
      : r.source_type === "post"
        ? "Social post"
        : r.source_type || "Marketing campaign";
  const lines = [`📣 Started from ${source}`];
  if (r.headline) lines.push(r.headline);
  if (r.body) lines.push(r.body);
  if (r.source_url) lines.push(r.source_url);
  return lines.join("\n");
}

/**
 * Meta sometimes delivers inbound events as type "unsupported" with an errors[]
 * code and no usable body. Check codes before assuming OTP — Click-to-WhatsApp
 * first messages commonly use 131060; login verification OTPs use 131051.
 */
function formatUnsupportedInbound(m: WaInboundMessage): string {
  const err = m.errors?.[0];
  const code = err?.code;
  const subtype = m.unsupported?.type;
  const details = err?.error_data?.details || err?.message || err?.title;
  const fromAd = !!m.referral;

  // Prefer specific Meta error codes (do not treat every "unsupported" as OTP).
  if (code === 131060) {
    return [
      fromAd
        ? "⚠️ First Click-to-WhatsApp message unavailable from Meta (error 131060)"
        : "⚠️ Message unavailable from Meta (error 131060)",
      fromAd
        ? "Meta often cannot expose the very first message after someone taps a Facebook/Instagram ad (especially on WhatsApp Business app / coexistence numbers). The lead may still appear below once they send a second message — ask them to reply again if needed."
        : "Often happens on the first message to a WhatsApp Business app / coexistence number. Ask the sender to message again.",
      details ? `Detail: ${details}` : null,
    ]
      .filter(Boolean)
      .join("\n");
  }

  if (code === 131051) {
    return [
      "⚠️ Facebook / WhatsApp verification OTP blocked by Meta (error 131051)",
      "",
      "Meta sent a code to this Cloud API number, but Cloud API webhooks never include the OTP digits.",
      "",
      "Do not use Page Settings → Connect WhatsApp → Send code for a Cloud API number.",
      "Link instead from WhatsApp Manager → Phone numbers → (this number) → Profile → Social accounts / Facebook → Connect a Page (no OTP; keeps Cloud API).",
      subtype ? `Meta type: ${subtype}` : null,
      details && !String(details).toLowerCase().includes("not supported") ? `Detail: ${details}` : null,
    ]
      .filter(Boolean)
      .join("\n");
  }

  const bits = [
    fromAd
      ? "Click-to-WhatsApp message arrived but Meta did not include readable content"
      : details || `Unsupported WhatsApp message type: ${m.type}`,
    code != null ? `Meta error ${code}` : null,
    subtype ? `subtype ${subtype}` : null,
  ].filter(Boolean);
  return `⚠️ ${bits.join(" · ")}`;
}

function mapInbound(m: WaInboundMessage): {
  type: MessageType;
  body: string | null;
  media?: WaMedia & { filename?: string };
} {
  let mapped: { type: MessageType; body: string | null; media?: WaMedia & { filename?: string } };

  // Prefer explicit unsupported / error payloads over empty type branches.
  if (m.type === "unsupported" || (m.errors?.length && !m.text?.body && !m.image && !m.audio && !m.video && !m.document)) {
    mapped = { type: "UNSUPPORTED", body: formatUnsupportedInbound(m) };
  } else switch (m.type) {
    case "text":
      mapped = { type: "TEXT", body: m.text?.body ?? "" };
      break;
    case "image":
      mapped = { type: "IMAGE", body: m.image?.caption ?? null, media: m.image };
      break;
    case "audio":
      mapped = { type: "AUDIO", body: null, media: m.audio };
      break;
    case "video":
      mapped = { type: "VIDEO", body: m.video?.caption ?? null, media: m.video };
      break;
    case "document":
      mapped = { type: "DOCUMENT", body: m.document?.caption ?? null, media: m.document };
      break;
    case "sticker":
      mapped = { type: "STICKER", body: null, media: m.sticker };
      break;
    case "location": {
      const l = m.location!;
      const label = [l.name, l.address].filter(Boolean).join(", ");
      mapped = {
        type: "LOCATION",
        body: `${label ? `${label}\n` : ""}https://maps.google.com/?q=${l.latitude},${l.longitude}`,
      };
      break;
    }
    case "contacts":
      mapped = {
        type: "TEXT",
        body: m.contacts?.length ? formatSharedContacts(m.contacts) : "Shared contact",
      };
      break;
    case "button": {
      const bits = [m.text?.body, m.button?.text, m.button?.payload].filter(Boolean);
      mapped = { type: "TEXT", body: [...new Set(bits)].join("\n").trim() };
      break;
    }
    case "interactive": {
      const ir = m.interactive;
      const title =
        ir?.button_reply?.title ||
        ir?.list_reply?.title ||
        ir?.nfm_reply?.body ||
        ir?.nfm_reply?.name ||
        "";
      const extra = ir?.list_reply?.description ? `\n${ir.list_reply.description}` : "";
      const withText = [m.text?.body, `${title}${extra}`.trim()].filter(Boolean);
      mapped = { type: "TEXT", body: [...new Set(withText)].join("\n").trim() };
      break;
    }
    case "reaction":
      mapped = { type: "TEXT", body: `Reacted ${m.reaction?.emoji ?? ""}`.trim() };
      break;
    case "system":
      mapped = {
        type: "TEXT",
        body: m.system?.body?.trim() || `[System notice${m.system?.type ? `: ${m.system.type}` : ""}]`,
      };
      break;
    case "order": {
      const items = (m.order?.product_items ?? [])
        .map((p) => {
          const qty = p.quantity != null ? ` ×${p.quantity}` : "";
          const price =
            p.item_price != null ? ` (${p.item_price}${p.currency ? ` ${p.currency}` : ""})` : "";
          return `• ${p.product_retailer_id ?? "item"}${qty}${price}`;
        })
        .join("\n");
      mapped = {
        type: "TEXT",
        body: [m.order?.text?.trim() || "Order", items].filter(Boolean).join("\n"),
      };
      break;
    }
    case "unknown":
      mapped = {
        type: "UNSUPPORTED",
        body: m.errors?.length
          ? formatUnsupportedInbound(m)
          : "⚠️ WhatsApp delivered an unknown message type with no readable body.",
      };
      break;
    default:
      mapped = {
        type: "UNSUPPORTED",
        body: m.errors?.length ? formatUnsupportedInbound(m) : `[Unsupported message type: ${m.type}]`,
      };
  }

  // Click-to-WhatsApp / ads: attach campaign context (customer often sends empty greeting).
  if (m.referral) {
    const ref = formatReferral(m.referral);
    const body = (mapped.body ?? "").trim();
    mapped = {
      ...mapped,
      type: mapped.type === "UNSUPPORTED" ? "TEXT" : mapped.type,
      body: body ? `${ref}\n\n${body}` : ref,
    };
  }

  return mapped;
}

/** WhatsApp `from` is digits. Prefix + so it is not re-read as a local Sri Lankan number. */
function inboundPhone(from: string): string {
  const digits = from.replace(/\D/g, "");
  if (!digits) return from.trim();
  return normalizePhone(from.trim().startsWith("+") ? from.trim() : `+${digits}`) ?? digits;
}

async function handleInbound(
  m: WaInboundMessage,
  profileName: string | undefined,
  phoneNumberId?: string,
): Promise<void> {
  if (await prisma.message.findUnique({ where: { waMessageId: m.id }, select: { id: true } })) return;

  // Even error details and unsupported payloads can contain message text or codes.
  if (m.type === "unsupported" || m.errors?.length)
    logger.warn("WhatsApp reported an unsupported inbound message or delivery error");

  const phone = inboundPhone(m.from);
  const contact = await prisma.contact.upsert({
    where: { phone },
    create: { phone, waProfileName: profileName },
    update: profileName ? { waProfileName: profileName } : {},
  });
  const conversation = await getOrCreateConversation(contact.id, phoneNumberId);
  const mapped = mapInbound(m);
  const receivedAt = new Date(Number(m.timestamp) * 1000);

  const message = await prisma.message.create({
    data: {
      conversationId: conversation.id,
      direction: "INBOUND",
      type: mapped.type,
      body: mapped.body,
      waMessageId: m.id,
      waMediaId: mapped.media?.id,
      mediaMime: mapped.media?.mime_type,
      mediaFilename: mapped.media?.filename,
      status: "RECEIVED",
      createdAt: receivedAt,
    },
  });

  const keyword = mapped.type === "TEXT" ? mapped.body?.trim().toUpperCase() ?? "" : "";
  if (OPT_OUT.has(keyword)) {
    await prisma.contact.update({ where: { id: contact.id }, data: { optedOutAt: new Date() } });
  } else if (OPT_IN.has(keyword)) {
    await prisma.contact.update({ where: { id: contact.id }, data: { optedOutAt: null } });
  }

  const updatedConversation = await prisma.conversation.update({
    where: { id: conversation.id },
    data: { lastMessageAt: receivedAt, lastInboundAt: receivedAt, unreadCount: { increment: 1 } },
    include: { contact: true },
  });

  if (mapped.media?.id) {
    await inboundMediaQueue.add("download", { messageId: message.id, waMediaId: mapped.media.id });
  }

  const audience = await contactAudience(contact.id, conversation.waPhoneNumberId);
  emitTo(audience.rooms, "message:new", serializeMessage(message));
  emitTo(audience.rooms, "conversation:update", {
    ...serializeConversation({ ...updatedConversation, messages: [message] }),
    sharedInbox: audience.sharedInbox,
  });
}

const STATUS_RANK: Record<string, number> = { QUEUED: 0, SENT: 1, DELIVERED: 2, READ: 3 };

/** Returns false if the message isn't known yet (status raced ahead of our DB write). */
async function handleStatus(s: WaStatus, phoneNumberId?: string): Promise<boolean> {
  const message = await prisma.message.findUnique({
    where: { waMessageId: s.id },
    include: { conversation: { select: { waPhoneNumberId: true } } },
  });
  if (!message) return false;
  if (phoneNumberId && message.conversation.waPhoneNumberId !== phoneNumberId) {
    logger.warn("Ignoring status update whose phone_number_id does not match message conversation");
    return true;
  }

  let next: MessageStatus | null = null;
  let errorCode: string | undefined;
  let errorMessage: string | undefined;

  if (s.status === "failed") {
    if (message.status !== "FAILED") {
      next = "FAILED";
      const e = s.errors?.[0];
      errorCode = e?.code ? String(e.code) : undefined;
      errorMessage = (e?.error_data?.details ?? e?.message ?? e?.title ?? "Delivery failed").slice(0, 500);
    }
  } else {
    const target = s.status.toUpperCase() as MessageStatus;
    if ((STATUS_RANK[target] ?? -1) > (STATUS_RANK[message.status] ?? 99)) next = target;
  }
  if (!next) return true;

  const updated = await prisma.message.update({
    where: { id: message.id },
    data: { status: next, errorCode, errorMessage },
    include: {
      sentBy: { select: { id: true, name: true } },
      conversation: { select: { contactId: true, waPhoneNumberId: true } },
    },
  });
  emitTo(
    await roomsForContact(updated.conversation.contactId, updated.conversation.waPhoneNumberId),
    "message:update",
    serializeMessage(updated),
  );

  if (next === "FAILED" && message.broadcastId && message.status !== "QUEUED") {
    await onBroadcastDeliveryFailed(message.broadcastId);
  }
  return true;
}

export class StatusNotReadyError extends Error {}

/** Resolve whether an inbound webhook phone_number_id belongs to an active configured line. */
async function resolveInboundLine(
  phoneNumberId: string | undefined,
  entryWabaId: string | undefined,
): Promise<string | null> {
  if (!phoneNumberId) {
    return config.WA_PHONE_NUMBER_ID || null;
  }
  const line = await prisma.waPhoneLine.findUnique({ where: { phoneNumberId } });
  if (line) {
    if (!line.isActive || line.status === "DISCONNECTED") {
      logger.warn("Quarantining webhook for disabled/disconnected WhatsApp business number");
      return null;
    }
    if (line.wabaId && entryWabaId && line.wabaId !== entryWabaId) {
      logger.warn("Quarantining webhook with mismatched WABA ID for configured phone number");
      return null;
    }
    return line.phoneNumberId;
  }
  // Fallback only if this exact phone_number_id matches WA_PHONE_NUMBER_ID in single-line config.
  if (config.WA_PHONE_NUMBER_ID && phoneNumberId === config.WA_PHONE_NUMBER_ID) {
    return phoneNumberId;
  }
  logger.warn("Quarantining webhook for unknown WhatsApp business phone_number_id");
  return null;
}

/** Worker: processes one webhook delivery from Meta. Idempotent; Meta may redeliver. */
export async function processWebhook(raw: unknown, attemptsMade: number): Promise<void> {
  const payload = raw as WaWebhookPayload;
  if (payload.object !== "whatsapp_business_account") {
    logger.info("Ignoring non-WABA webhook payload");
    return;
  }
  let missingStatus = false;

  for (const entry of payload.entry ?? []) {
    const entryWabaId = typeof entry.id === "string" ? entry.id : undefined;
    for (const change of entry.changes ?? []) {
      if (change.field !== "messages") {
        logger.info("Ignoring WhatsApp webhook field (only messages are ingested)");
        continue;
      }
      const v = change.value;
      const resolvedPhoneId = await resolveInboundLine(v.metadata?.phone_number_id, entryWabaId);
      if (!resolvedPhoneId) continue;

      const names = new Map((v.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]));
      for (const m of v.messages ?? []) await handleInbound(m, names.get(m.from), resolvedPhoneId);
      for (const s of v.statuses ?? []) {
        if (!(await handleStatus(s, resolvedPhoneId))) missingStatus = true;
      }
    }
  }

  if (missingStatus && attemptsMade < 2) {
    throw new StatusNotReadyError("Status for unknown message; retrying later");
  }
}

/** Worker: copies inbound media from Meta into our private bucket (Meta deletes it after ~7 days). */
export async function processInboundMedia(messageId: string, waMediaId: string): Promise<void> {
  if (config.WA_DRY_RUN) {
    logger.info("[WA_DRY_RUN] skipping inbound media download");
    return;
  }
  const message = await prisma.message.findUnique({
    where: { id: messageId },
    include: { conversation: { select: { contactId: true, waPhoneNumberId: true } } },
  });
  if (!message || message.mediaKey) return;

  const { buffer, mime } = await downloadMedia(waMediaId, message.conversation.waPhoneNumberId);
  const ext = mime.split("/")[1]?.split(";")[0] ?? "bin";
  const filename = message.mediaFilename ?? `${message.type.toLowerCase()}.${ext}`;
  const key = buildMediaKey("inbound", filename);
  await putObject(key, buffer, mime);

  const updated = await prisma.message.update({
    where: { id: messageId },
    data: { mediaKey: key, mediaMime: mime, mediaSize: buffer.length, mediaFilename: filename },
  });
  emitTo(
    await roomsForContact(message.conversation.contactId, message.conversation.waPhoneNumberId),
    "message:update",
    serializeMessage(updated),
  );
}
