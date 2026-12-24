import { useEffect, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from "expo-audio";
import { pickFile, uploadFile, type UploadResult } from "@/lib/upload";
import type { ComposePayload } from "@/lib/types";
import { formatBytes } from "@/lib/format";
import { Banner, colors, IconButton, notify } from "./ui";
import { TemplatePicker } from "./TemplatePicker";

/** Per-conversation+line draft store so switching chats or numbers never leaks drafts. */
const draftStore = new Map<string, string>();

/**
 * Message input used for both 1:1 chats and group broadcasts.
 * `freeFormAllowed = false` means only templates can be sent (24h window closed).
 */
export function Composer({
  onSend,
  freeFormAllowed = true,
  placeholder = "Type a message",
  disabledReason,
  windowNotice,
  draftKey,
}: {
  onSend: (payload: ComposePayload) => Promise<void>;
  freeFormAllowed?: boolean;
  placeholder?: string;
  disabledReason?: string;
  /** Shown when WhatsApp will only deliver an approved template (24h window closed). */
  windowNotice?: string;
  /** Unique key (e.g. conversationId + phoneNumberId) to isolate unsent drafts. */
  draftKey?: string;
}) {
  const insets = useSafeAreaInsets();
  const [text, setTextState] = useState(() => (draftKey ? draftStore.get(draftKey) ?? "" : ""));
  const setText = (next: string) => {
    setTextState(next);
    if (draftKey) {
      if (next) draftStore.set(draftKey, next);
      else draftStore.delete(draftKey);
    }
  };
  useEffect(() => {
    if (draftKey) setTextState(draftStore.get(draftKey) ?? "");
  }, [draftKey]);
  const [attachment, setAttachment] = useState<UploadResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);

  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(recorder);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      notify("Could not send", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const attach = () =>
    run(async () => {
      const file = await pickFile();
      if (file) setAttachment(await uploadFile(file));
    });

  const send = () =>
    run(async () => {
      if (attachment) {
        await onSend({ kind: "media", uploadToken: attachment.uploadToken, caption: text.trim() || undefined });
        setAttachment(null);
      } else {
        if (!text.trim()) return;
        await onSend({ kind: "text", body: text.trim() });
      }
      setText("");
    });

  const startRecording = async () => {
    const { granted } = await requestRecordingPermissionsAsync();
    if (!granted) return notify("Microphone permission is required to record voice messages");
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await recorder.prepareToRecordAsync();
    recorder.record();
  };

  const stopRecording = (sendIt: boolean) =>
    run(async () => {
      await recorder.stop();
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
      const uri = recorder.uri;
      if (!sendIt || !uri) return;
      const isWeb = Platform.OS === "web";
      const uploaded = await uploadFile(
        { uri, name: isWeb ? "voice.webm" : "voice.m4a", mimeType: isWeb ? "audio/webm" : "audio/mp4" },
        { voice: true },
      );
      await onSend({ kind: "media", uploadToken: uploaded.uploadToken });
    });

  if (disabledReason) return <Banner>{disabledReason}</Banner>;

  if (recorderState.isRecording) {
    const secs = Math.floor((recorderState.durationMillis ?? 0) / 1000);
    return (
      <View style={s.bar}>
        <IconButton icon="trash-outline" color={colors.danger} onPress={() => stopRecording(false)} label="Discard" />
        <View style={s.recording}>
          <Ionicons name="mic" size={18} color={colors.danger} />
          <Text style={{ marginLeft: 6, color: colors.text }}>
            Recording {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}
          </Text>
        </View>
        <IconButton icon="send" onPress={() => stopRecording(true)} label="Send voice message" />
      </View>
    );
  }

  return (
    <View style={{ paddingBottom: Platform.OS === "android" ? Math.max(insets.bottom, 4) : insets.bottom }}>
      {windowNotice ? <Banner tone="info">{windowNotice}</Banner> : null}
      {!freeFormAllowed && (
        <Banner>
          Free-form messages are only allowed within 24 hours of the customer's last message. Use an approved
          template to start the conversation.
        </Banner>
      )}
      {attachment && (
        <View style={s.attachment}>
          <Ionicons name="attach" size={18} color={colors.primary} />
          <Text style={{ flex: 1, marginLeft: 6 }} numberOfLines={1}>
            {attachment.filename} · {formatBytes(attachment.size)} · sends as {attachment.sendAs.toLowerCase()}
          </Text>
          <IconButton icon="close" color={colors.muted} size={18} onPress={() => setAttachment(null)} />
        </View>
      )}
      <View style={s.bar}>
        <IconButton icon="document-text-outline" onPress={() => setTemplatesOpen(true)} label="Templates" disabled={busy} />
        {freeFormAllowed && <IconButton icon="attach" onPress={attach} label="Attach file" disabled={busy} />}
        <TextInput
          style={s.input}
          value={text}
          onChangeText={setText}
          placeholder={freeFormAllowed ? (attachment ? "Add a caption (optional)" : placeholder) : "Templates only"}
          placeholderTextColor={colors.muted}
          editable={freeFormAllowed && !busy}
          multiline
          scrollEnabled
          textAlignVertical="center"
          maxLength={4096}
          onKeyPress={(e) => {
            // Desktop: Enter sends, Shift+Enter inserts a newline.
            const ne = e.nativeEvent as { key: string; shiftKey?: boolean };
            if (Platform.OS === "web" && ne.key === "Enter" && !ne.shiftKey) {
              (e as unknown as { preventDefault: () => void }).preventDefault();
              send();
            }
          }}
        />
        {busy ? (
          <ActivityIndicator color={colors.primary} style={{ marginHorizontal: 8 }} />
        ) : freeFormAllowed && !text.trim() && !attachment ? (
          <IconButton icon="mic" onPress={startRecording} label="Record voice message" />
        ) : (
          <IconButton icon="send" onPress={send} label="Send" disabled={!freeFormAllowed} />
        )}
      </View>
      <TemplatePicker visible={templatesOpen} onClose={() => setTemplatesOpen(false)} onSend={onSend} />
    </View>
  );
}

const s = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "flex-end",
    padding: 8,
    backgroundColor: colors.card,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  input: {
    flex: 1,
    // One line by default; grow to 7 lines then scroll.
    minHeight: 40,
    maxHeight: 10 * 2 + 20 * 7, // padding + 7 × lineHeight
    borderRadius: 20,
    backgroundColor: colors.bg,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15,
    lineHeight: 20,
    color: colors.text,
    marginHorizontal: 4,
  },
  recording: { flex: 1, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, minHeight: 40 },
  attachment: {
    flexDirection: "row",
    alignItems: "center",
    padding: 8,
    paddingHorizontal: 12,
    backgroundColor: "#ECF7F5",
  },
});
