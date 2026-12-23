import { useMemo, useState } from "react";
import {
  Image,
  Linking,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { Media, Message } from "@/lib/types";
import { formatBytes, formatDateTime } from "@/lib/format";
import { AudioPlayer } from "./AudioPlayer";
import { colors } from "./ui";

const URL_RE = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/gi;
/** Collapse long bodies so the thread stays scannable (WhatsApp-style). */
const COLLAPSE_AT = 280;

function mimeLabel(mime: string | null | undefined, filename?: string | null): string {
  const lower = `${mime ?? ""} ${filename ?? ""}`.toLowerCase();
  if (lower.includes("pdf")) return "PDF";
  if (lower.includes("word") || lower.includes(".doc")) return "DOC";
  if (lower.includes("sheet") || lower.includes(".xls")) return "XLS";
  if (lower.includes("presentation") || lower.includes(".ppt")) return "PPT";
  if (lower.includes("zip") || lower.includes("rar")) return "ZIP";
  if (lower.includes("video")) return "Video";
  if (lower.includes("audio")) return "Audio";
  if (lower.includes("image")) return "Image";
  const ext = filename?.split(".").pop()?.toUpperCase();
  return ext && ext.length <= 5 ? ext : "File";
}

function fileIcon(mime: string | null | undefined, filename?: string | null): keyof typeof Ionicons.glyphMap {
  const label = mimeLabel(mime, filename);
  if (label === "PDF") return "document-text";
  if (label === "Video") return "videocam";
  if (label === "Audio") return "musical-notes";
  if (label === "Image") return "image";
  return "document";
}

async function viewMedia(url: string) {
  await Linking.openURL(url).catch(() => undefined);
}

async function saveMedia(url: string, filename?: string | null) {
  if (Platform.OS === "web" && typeof document !== "undefined") {
    try {
      const res = await fetch(url);
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename || "download";
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objectUrl);
      return;
    } catch {
      /* fall through */
    }
  }
  await Linking.openURL(url).catch(() => undefined);
}

function LinkifiedBody({ text, style }: { text: string; style: object }) {
  const parts: { text: string; url?: string }[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    const raw = match[0];
    const start = match.index ?? 0;
    if (start > last) parts.push({ text: text.slice(last, start) });
    const href = raw.startsWith("http") ? raw : `https://${raw}`;
    parts.push({ text: raw, url: href });
    last = start + raw.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  if (parts.length === 0) parts.push({ text });

  return (
    <Text style={style} selectable>
      {parts.map((p, i) =>
        p.url ? (
          <Text key={i} style={s.link} onPress={() => Linking.openURL(p.url!).catch(() => undefined)}>
            {p.text}
          </Text>
        ) : (
          <Text key={i}>{p.text}</Text>
        ),
      )}
    </Text>
  );
}

function ExpandableBody({ text, style }: { text: string; style: object }) {
  const [expanded, setExpanded] = useState(false);
  const needsCollapse = text.length > COLLAPSE_AT || text.split("\n").length > 6;
  const shown = useMemo(() => {
    if (!needsCollapse || expanded) return text;
    if (text.length > COLLAPSE_AT) return `${text.slice(0, COLLAPSE_AT).trimEnd()}…`;
    const lines = text.split("\n").slice(0, 6);
    return `${lines.join("\n")}…`;
  }, [text, needsCollapse, expanded]);

  return (
    <View>
      <LinkifiedBody text={shown} style={style} />
      {needsCollapse && !expanded ? (
        <Pressable onPress={() => setExpanded(true)} hitSlop={6}>
          <Text style={s.readMore}>Read more</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function StatusIcon({ m }: { m: Message }) {
  switch (m.status) {
    case "QUEUED":
      return <Ionicons name="time-outline" size={14} color={colors.muted} />;
    case "SENT":
      return <Ionicons name="checkmark" size={14} color={colors.muted} />;
    case "DELIVERED":
      return <Ionicons name="checkmark-done" size={14} color={colors.muted} />;
    case "READ":
      return <Ionicons name="checkmark-done" size={14} color="#34B7F1" />;
    case "FAILED":
      return <Ionicons name="alert-circle" size={14} color={colors.danger} />;
    case "SKIPPED":
      return <Ionicons name="remove-circle-outline" size={14} color={colors.warning} />;
    default:
      return null;
  }
}

function ActionBar({ url, filename }: { url: string; filename?: string | null }) {
  return (
    <View style={s.actions}>
      <Pressable style={s.actionBtn} onPress={() => void viewMedia(url)}>
        <Text style={s.actionText}>View</Text>
      </Pressable>
      <View style={s.actionDivider} />
      <Pressable style={s.actionBtn} onPress={() => void saveMedia(url, filename)}>
        <Text style={s.actionText}>Save as…</Text>
      </Pressable>
    </View>
  );
}

function ImageViewer({
  visible,
  url,
  filename,
  onClose,
}: {
  visible: boolean;
  url: string;
  filename?: string | null;
  onClose: () => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={s.viewerRoot}>
        <Pressable style={s.viewerBackdrop} onPress={onClose} />
        <View style={s.viewerCard}>
          <Image source={{ uri: url }} style={s.viewerImage} resizeMode="contain" />
          <View style={s.viewerActions}>
            <Pressable style={s.viewerBtn} onPress={() => void viewMedia(url)}>
              <Ionicons name="open-outline" size={18} color="#fff" />
              <Text style={s.viewerBtnText}>Open</Text>
            </Pressable>
            <Pressable style={s.viewerBtn} onPress={() => void saveMedia(url, filename)}>
              <Ionicons name="download-outline" size={18} color="#fff" />
              <Text style={s.viewerBtnText}>Save</Text>
            </Pressable>
            <Pressable style={s.viewerBtn} onPress={onClose}>
              <Ionicons name="close" size={18} color="#fff" />
              <Text style={s.viewerBtnText}>Close</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

/** WhatsApp-style image / video / document block used by chat + broadcast bubbles. */
export function WaMediaBlock({
  type,
  media,
  outbound,
}: {
  type: Message["type"] | string;
  media: Media;
  outbound?: boolean;
}) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const { url, mime, filename, size } = media;
  const kind = String(type).toUpperCase();

  if (kind === "IMAGE" || kind === "STICKER") {
    return (
      <View style={s.mediaWrap}>
        <Pressable onPress={() => setPreviewOpen(true)}>
          <Image source={{ uri: url }} style={s.image} resizeMode="cover" />
          <View style={s.imageHint}>
            <Ionicons name="expand-outline" size={14} color="#fff" />
            <Text style={s.imageHintText}>Tap to view</Text>
          </View>
        </Pressable>
        <ActionBar url={url} filename={filename ?? "image.jpg"} />
        <ImageViewer
          visible={previewOpen}
          url={url}
          filename={filename ?? "image.jpg"}
          onClose={() => setPreviewOpen(false)}
        />
      </View>
    );
  }

  if (kind === "AUDIO") {
    return (
      <View style={s.mediaWrap}>
        <AudioPlayer url={url} />
        <ActionBar url={url} filename={filename ?? "audio.ogg"} />
      </View>
    );
  }

  if (kind === "VIDEO") {
    return (
      <View style={s.mediaWrap}>
        <Pressable style={s.videoCard} onPress={() => void viewMedia(url)}>
          <View style={s.videoPlay}>
            <Ionicons name="play" size={28} color="#fff" />
          </View>
          <Text style={s.videoLabel}>Video</Text>
          <Text style={s.fileMeta}>{formatBytes(size) || "Tap to play"}</Text>
        </Pressable>
        <ActionBar url={url} filename={filename ?? "video.mp4"} />
      </View>
    );
  }

  // Documents / other files — WhatsApp document card
  const label = mimeLabel(mime, filename);
  const icon = fileIcon(mime, filename);
  const iconColor = label === "PDF" ? "#E53935" : outbound ? colors.primaryDark : colors.primary;
  return (
    <View style={s.mediaWrap}>
      <Pressable style={s.docCard} onPress={() => void viewMedia(url)}>
        <View style={[s.docIconWrap, label === "PDF" && { backgroundColor: "#FDECEA" }]}>
          <Ionicons name={icon} size={28} color={iconColor} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={s.fileName} numberOfLines={2}>
            {filename || "Document"}
          </Text>
          <Text style={s.fileMeta} numberOfLines={1}>
            {[label, formatBytes(size)].filter(Boolean).join(" · ")}
          </Text>
        </View>
      </Pressable>
      <ActionBar url={url} filename={filename ?? "document"} />
    </View>
  );
}

function MediaContent({ m }: { m: Message }) {
  if (!m.media) {
    if (m.direction === "INBOUND" && ["IMAGE", "AUDIO", "VIDEO", "DOCUMENT", "STICKER"].includes(m.type)) {
      return <Text style={s.mutedText}>Downloading media…</Text>;
    }
    return null;
  }
  return <WaMediaBlock type={m.type} media={m.media} outbound={m.direction === "OUTBOUND"} />;
}

export function MessageBubble({ m }: { m: Message }) {
  const out = m.direction === "OUTBOUND";
  const unsupported = m.type === "UNSUPPORTED";
  const showBody = m.body && !(m.type === "TEMPLATE" && m.body.startsWith("[Template"));
  return (
    <View style={[s.wrap, out ? s.wrapOut : s.wrapIn]}>
      <View style={[s.bubble, out ? s.out : s.in, unsupported && s.unsupported]}>
        {out && m.sentBy ? (
          <Text style={s.sender}>
            {m.sentBy.name}
            {m.broadcastId ? " · group message" : ""}
          </Text>
        ) : null}
        {m.type === "TEMPLATE" ? <Text style={s.template}>Template · {m.templateName}</Text> : null}
        {unsupported ? <Text style={s.unsupportedLabel}>Meta blocked this message type</Text> : null}
        <MediaContent m={m} />
        {showBody ? (
          <ExpandableBody text={m.body!} style={unsupported ? s.unsupportedBody : s.body} />
        ) : null}
        {(m.status === "FAILED" || m.status === "SKIPPED") && m.errorMessage ? (
          <Text style={[s.error, m.status === "SKIPPED" && { color: colors.warning }]}>{m.errorMessage}</Text>
        ) : null}
        <View style={s.meta}>
          <Text style={s.time}>{formatDateTime(m.createdAt)}</Text>
          {out ? <StatusIcon m={m} /> : null}
        </View>
      </View>
    </View>
  );
}

/** Compact expandable text for broadcast history (no Message object). */
export function ExpandableMessageText({ text, style }: { text: string; style?: object }) {
  return <ExpandableBody text={text} style={style ?? s.body} />;
}

const s = StyleSheet.create({
  wrap: { paddingHorizontal: 10, marginVertical: 3, flexDirection: "row" },
  wrapOut: { justifyContent: "flex-end" },
  wrapIn: { justifyContent: "flex-start" },
  bubble: {
    maxWidth: "82%",
    minWidth: 120,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingTop: 6,
    paddingBottom: 4,
    overflow: "hidden",
  },
  out: { backgroundColor: colors.outBubble, borderTopRightRadius: 2 },
  in: { backgroundColor: colors.inBubble, borderTopLeftRadius: 2 },
  unsupported: {
    backgroundColor: colors.warningBg,
    borderWidth: 1,
    borderColor: "#FEC84B",
  },
  unsupportedLabel: {
    fontSize: 11,
    fontWeight: "700",
    color: colors.warning,
    marginBottom: 4,
    paddingHorizontal: 2,
  },
  sender: { fontSize: 11, fontWeight: "700", color: colors.primaryDark, marginBottom: 2, paddingHorizontal: 2 },
  template: { fontSize: 11, color: colors.muted, fontStyle: "italic", marginBottom: 2, paddingHorizontal: 2 },
  body: { fontSize: 15, color: colors.text, paddingHorizontal: 2 },
  unsupportedBody: { fontSize: 14, color: colors.warning, paddingHorizontal: 2, lineHeight: 20 },
  link: { fontSize: 15, color: colors.primaryDark, textDecorationLine: "underline" },
  readMore: { fontSize: 14, fontWeight: "700", color: colors.primary, marginTop: 2, paddingHorizontal: 2 },
  meta: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", marginTop: 2, gap: 4, paddingHorizontal: 2 },
  time: { fontSize: 10, color: colors.muted },
  error: { fontSize: 12, color: colors.danger, marginTop: 4, paddingHorizontal: 2 },
  mutedText: { fontSize: 12, color: colors.muted, paddingHorizontal: 2 },

  mediaWrap: { marginBottom: 4, borderRadius: 8, overflow: "hidden" },
  image: { width: 260, maxWidth: "100%", height: 220, borderRadius: 8, backgroundColor: "#E5E7EB" },
  imageHint: {
    position: "absolute",
    left: 8,
    bottom: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "rgba(0,0,0,0.45)",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
  },
  imageHintText: { color: "#fff", fontSize: 11, fontWeight: "600" },

  videoCard: {
    width: 260,
    maxWidth: "100%",
    height: 160,
    borderRadius: 8,
    backgroundColor: "#111827",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  videoPlay: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: "rgba(255,255,255,0.25)",
    alignItems: "center",
    justifyContent: "center",
    paddingLeft: 3,
  },
  videoLabel: { color: "#fff", fontWeight: "700", fontSize: 14 },

  docCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 10,
    backgroundColor: "rgba(0,0,0,0.04)",
    borderRadius: 8,
    minWidth: 220,
  },
  docIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 8,
    backgroundColor: "rgba(11,122,108,0.1)",
    alignItems: "center",
    justifyContent: "center",
  },
  fileName: { fontWeight: "600", color: colors.text, fontSize: 14 },
  fileMeta: { fontSize: 12, color: colors.muted, marginTop: 2 },

  actions: {
    flexDirection: "row",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(0,0,0,0.08)",
    marginTop: 2,
  },
  actionBtn: { flex: 1, paddingVertical: 10, alignItems: "center" },
  actionDivider: { width: StyleSheet.hairlineWidth, backgroundColor: "rgba(0,0,0,0.1)" },
  actionText: { fontSize: 14, fontWeight: "600", color: colors.primaryDark },

  viewerRoot: { flex: 1, backgroundColor: "rgba(0,0,0,0.85)", justifyContent: "center", alignItems: "center" },
  viewerBackdrop: { ...StyleSheet.absoluteFill },
  viewerCard: { width: "92%", maxWidth: 720, maxHeight: "88%", zIndex: 1 },
  viewerImage: { width: "100%", height: 480, maxHeight: "78%", borderRadius: 8, backgroundColor: "#000" },
  viewerActions: { flexDirection: "row", justifyContent: "center", gap: 18, marginTop: 14 },
  viewerBtn: { flexDirection: "row", alignItems: "center", gap: 6, padding: 8 },
  viewerBtnText: { color: "#fff", fontWeight: "600", fontSize: 14 },
});
