import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { config } from "../config.js";
import { logger } from "./logger.js";

interface StoredObject {
  stream: Readable;
  contentLength?: number;
}

interface Storage {
  init(): Promise<void>;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<StoredObject>;
}

/** Files on the VM's disk (Docker volume). Simple and fast for a single server; back up the volume. */
class LocalStorage implements Storage {
  private root = path.resolve(config.MEDIA_DIR);

  private resolve(key: string): string {
    const full = path.resolve(this.root, key);
    if (!full.startsWith(this.root + path.sep)) throw new Error("Invalid media key");
    return full;
  }

  async init() {
    await fsp.mkdir(this.root, { recursive: true });
  }

  async put(key: string, body: Buffer) {
    const full = this.resolve(key);
    await fsp.mkdir(path.dirname(full), { recursive: true });
    await fsp.writeFile(full, body, { mode: 0o600 });
  }

  async get(key: string) {
    const full = this.resolve(key);
    const stat = await fsp.stat(full);
    return { stream: fs.createReadStream(full), contentLength: stat.size };
  }
}

/** Any S3-compatible service: Cloudflare R2, AWS S3, Backblaze B2, Wasabi. */
class S3Storage implements Storage {
  private client = new S3Client({
    region: config.S3_REGION,
    endpoint: config.S3_ENDPOINT || undefined,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    credentials: { accessKeyId: config.S3_ACCESS_KEY!, secretAccessKey: config.S3_SECRET_KEY! },
  });

  async init() {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: config.S3_BUCKET }));
    } catch {
      logger.info({ bucket: config.S3_BUCKET }, "Creating media bucket");
      await this.client.send(new CreateBucketCommand({ Bucket: config.S3_BUCKET }));
    }
  }

  async put(key: string, body: Buffer, contentType: string) {
    await this.client.send(
      new PutObjectCommand({ Bucket: config.S3_BUCKET, Key: key, Body: body, ContentType: contentType }),
    );
  }

  async get(key: string) {
    const res = await this.client.send(new GetObjectCommand({ Bucket: config.S3_BUCKET, Key: key }));
    return { stream: res.Body as Readable, contentLength: res.ContentLength };
  }
}

const storage: Storage = config.STORAGE_DRIVER === "s3" ? new S3Storage() : new LocalStorage();

export const ensureStorage = () => storage.init();

export function buildMediaKey(prefix: "inbound" | "outbound", filename?: string): string {
  const now = new Date();
  const safe = (filename ?? "file").replace(/[^\w.\-]+/g, "_").slice(-80);
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${prefix}/${now.getUTCFullYear()}/${month}/${crypto.randomUUID()}-${safe}`;
}

export const putObject = (key: string, body: Buffer, contentType: string) => storage.put(key, body, contentType);

export const getObjectStream = (key: string) => storage.get(key);

export async function getObjectBuffer(key: string): Promise<Buffer> {
  const { stream } = await storage.get(key);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}
