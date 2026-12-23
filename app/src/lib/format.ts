import type { Message } from "./types";

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const diffDays = (now.getTime() - d.getTime()) / 86_400_000;
  if (diffDays < 7) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString();
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString([], {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function formatPhone(phone: string): string {
  return `+${phone}`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function messagePreview(m: Message | null): string {
  if (!m) return "";
  const prefix = m.direction === "OUTBOUND" ? "You: " : "";
  switch (m.type) {
    case "IMAGE":
      return `${prefix}📷 Photo${m.body ? ` · ${m.body}` : ""}`;
    case "AUDIO":
      return `${prefix}🎤 Voice message`;
    case "VIDEO":
      return `${prefix}🎬 Video`;
    case "DOCUMENT":
      return `${prefix}📄 ${m.media?.filename ?? "Document"}`;
    case "STICKER":
      return `${prefix}Sticker`;
    case "LOCATION":
      return `${prefix}📍 Location`;
    case "TEMPLATE":
      return `${prefix}Template: ${m.templateName}`;
    default:
      return `${prefix}${m.body ?? ""}`;
  }
}
