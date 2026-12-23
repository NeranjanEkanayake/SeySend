import type { MessageType } from "@prisma/client";

const MB = 1024 * 1024;

const IMAGE_MIMES = new Set(["image/jpeg", "image/png"]);
const VIDEO_MIMES = new Set(["video/mp4", "video/3gpp"]);
const AUDIO_MIMES = new Set([
  "audio/aac",
  "audio/amr",
  "audio/mpeg",
  "audio/mp4",
  "audio/ogg",
  "audio/x-m4a",
  "audio/m4a",
]);

/**
 * Picks the WhatsApp message type for an uploaded file. Files that exceed the native
 * limits (image 5 MB, audio/video 16 MB) or use other formats are sent as documents.
 */
export function classifyMedia(mime: string, size: number): Extract<MessageType, "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT"> {
  const base = mime.split(";")[0].trim().toLowerCase();
  if (IMAGE_MIMES.has(base) && size <= 5 * MB) return "IMAGE";
  if (VIDEO_MIMES.has(base) && size <= 16 * MB) return "VIDEO";
  if (AUDIO_MIMES.has(base) && size <= 16 * MB) return "AUDIO";
  return "DOCUMENT";
}

/** WhatsApp rejects some aliases browsers/phones report for m4a recordings. */
export function normalizeMimeForWhatsApp(mime: string): string {
  const base = mime.split(";")[0].trim().toLowerCase();
  if (base === "audio/x-m4a" || base === "audio/m4a") return "audio/mp4";
  return base;
}

export const MAX_DOCUMENT_BYTES = 100 * MB;
