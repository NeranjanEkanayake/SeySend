import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { logger } from "./logger.js";

async function runFfmpeg(args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const proc = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    proc.stderr.on("data", (d) => (stderr += d));
    proc.on("error", reject);
    proc.on("close", (code) => (code === 0 ? resolve() : reject(new Error(stderr || `ffmpeg exited ${code}`))));
  });
}

/**
 * Converts a recording (m4a from Android/iOS, webm from browsers) to mono OGG/Opus,
 * the only format WhatsApp displays as a voice note. Returns null if ffmpeg is unavailable.
 */
export async function toVoiceNote(input: Buffer, ext: string): Promise<Buffer | null> {
  const id = crypto.randomUUID();
  const inPath = path.join(os.tmpdir(), `${id}${ext || ".bin"}`);
  const outPath = path.join(os.tmpdir(), `${id}.ogg`);
  try {
    await fs.writeFile(inPath, input);
    await runFfmpeg([
      "-y",
      "-loglevel",
      "error",
      "-i",
      inPath,
      "-vn",
      "-ac",
      "1",
      "-c:a",
      "libopus",
      "-b:a",
      "32k",
      outPath,
    ]);
    return await fs.readFile(outPath);
  } catch (err) {
    logger.warn({ err }, "Voice note conversion failed; sending original audio");
    return null;
  } finally {
    await Promise.all([fs.rm(inPath, { force: true }), fs.rm(outPath, { force: true })]);
  }
}

export type CompressedMedia = {
  buffer: Buffer;
  mime: string;
  filename: string;
  compressed: boolean;
};

/**
 * Re-encode images for storage: max 1920px long edge, high-quality JPEG (or PNG for PNG/WebP sources).
 */
export async function compressImage(
  input: Buffer,
  originalName: string,
  mime: string,
): Promise<CompressedMedia | null> {
  const id = crypto.randomUUID();
  const ext = path.extname(originalName).toLowerCase() || mimeToExt(mime) || ".bin";
  const inPath = path.join(os.tmpdir(), `${id}${ext}`);
  const preferPng = mime === "image/png" || mime === "image/webp";
  const outExt = preferPng ? ".png" : ".jpg";
  const outMime = preferPng ? "image/png" : "image/jpeg";
  const outPath = path.join(os.tmpdir(), `${id}-out${outExt}`);
  const base = path.parse(originalName).name || "image";

  try {
    await fs.writeFile(inPath, input);
    // Cap longest side at 1920 while preserving aspect ratio.
    const vf = "scale=1920:1920:force_original_aspect_ratio=decrease";
    if (preferPng) {
      await runFfmpeg(["-y", "-loglevel", "error", "-i", inPath, "-vf", vf, "-compression_level", "6", outPath]);
    } else {
      // -q:v 3 ≈ high quality JPEG
      await runFfmpeg(["-y", "-loglevel", "error", "-i", inPath, "-vf", vf, "-q:v", "3", outPath]);
    }
    const buffer = await fs.readFile(outPath);
    if (buffer.length >= input.length && mime === outMime) {
      return { buffer: input, mime, filename: originalName, compressed: false };
    }
    return {
      buffer,
      mime: outMime,
      filename: `${base}${outExt}`,
      compressed: buffer.length < input.length,
    };
  } catch (err) {
    logger.warn({ err }, "Image compression failed; storing original");
    return null;
  } finally {
    await Promise.all([fs.rm(inPath, { force: true }), fs.rm(outPath, { force: true })]);
  }
}

/**
 * Re-encode video: max 1280px width, H.264 CRF 28, AAC 128k.
 */
export async function compressVideo(
  input: Buffer,
  originalName: string,
): Promise<CompressedMedia | null> {
  const id = crypto.randomUUID();
  const ext = path.extname(originalName).toLowerCase() || ".mp4";
  const inPath = path.join(os.tmpdir(), `${id}${ext}`);
  const outPath = path.join(os.tmpdir(), `${id}-out.mp4`);
  const base = path.parse(originalName).name || "video";

  try {
    await fs.writeFile(inPath, input);
    await runFfmpeg([
      "-y",
      "-loglevel",
      "error",
      "-i",
      inPath,
      "-vf",
      "scale=1280:1280:force_original_aspect_ratio=decrease",
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "28",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-movflags",
      "+faststart",
      "-pix_fmt",
      "yuv420p",
      outPath,
    ]);
    const buffer = await fs.readFile(outPath);
    if (buffer.length >= input.length) {
      return { buffer: input, mime: "video/mp4", filename: originalName, compressed: false };
    }
    return {
      buffer,
      mime: "video/mp4",
      filename: `${base}.mp4`,
      compressed: true,
    };
  } catch (err) {
    logger.warn({ err }, "Video compression failed; storing original");
    return null;
  } finally {
    await Promise.all([fs.rm(inPath, { force: true }), fs.rm(outPath, { force: true })]);
  }
}

function mimeToExt(mime: string): string | null {
  switch (mime) {
    case "image/jpeg":
      return ".jpg";
    case "image/png":
      return ".png";
    case "image/webp":
      return ".webp";
    case "video/mp4":
      return ".mp4";
    case "video/3gpp":
      return ".3gp";
    default:
      return null;
  }
}
