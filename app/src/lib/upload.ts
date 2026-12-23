import { Platform } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { api } from "./api";

export interface UploadResult {
  uploadToken: string;
  filename: string;
  mime: string;
  size: number;
  sendAs: "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT";
}

export interface LocalFile {
  uri: string;
  name: string;
  mimeType?: string;
  /** Present on web: the browser File object. */
  file?: File | Blob;
}

export async function pickFile(): Promise<LocalFile | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: "*/*",
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled || !result.assets?.length) return null;
  const a = result.assets[0];
  return { uri: a.uri, name: a.name, mimeType: a.mimeType ?? undefined, file: a.file };
}

/** `voice: true` asks the server to convert the recording to OGG/Opus so WhatsApp shows it as a voice note. */
export async function uploadFile(f: LocalFile, opts: { voice?: boolean } = {}): Promise<UploadResult> {
  const form = new FormData();
  if (opts.voice) form.append("voice", "1");
  if (Platform.OS === "web") {
    const blob = f.file ?? (await (await fetch(f.uri)).blob());
    form.append("file", blob, f.name);
  } else {
    // React Native's FormData accepts { uri, name, type } descriptors for local files.
    form.append("file", { uri: f.uri, name: f.name, type: f.mimeType ?? "application/octet-stream" } as unknown as Blob);
  }
  return api<UploadResult>("/uploads", { form });
}
