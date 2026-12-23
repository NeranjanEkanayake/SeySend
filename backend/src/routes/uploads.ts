import path from "node:path";
import { Router } from "express";
import multer from "multer";
import { config } from "../config.js";
import { badRequest } from "../lib/errors.js";
import { buildMediaKey, putObject } from "../lib/storage.js";
import { compressImage, compressVideo, toVoiceNote } from "../lib/transcode.js";
import { logger } from "../lib/logger.js";
import { currentUser, requireAuth } from "../auth/middleware.js";
import { signUploadToken } from "../auth/tokens.js";
import { classifyMedia } from "../whatsapp/media.js";

export const uploadsRouter = Router();
uploadsRouter.use(requireAuth);

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".3gp": "video/3gpp",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".amr": "audio/amr",
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".txt": "text/plain",
  ".csv": "text/csv",
};
const ALLOWED_MIMES = new Set([...Object.values(MIME_BY_EXT), "audio/x-m4a", "audio/webm", "audio/m4a"]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
});

uploadsRouter.post("/", upload.single("file"), async (req, res) => {
  const user = currentUser(req);
  const file = req.file;
  if (!file) throw badRequest("No file uploaded (field name must be 'file')");

  const ext = path.extname(file.originalname).toLowerCase();
  let mime = file.mimetype.split(";")[0].toLowerCase();
  if (!ALLOWED_MIMES.has(mime)) mime = MIME_BY_EXT[ext] ?? mime;
  if (!ALLOWED_MIMES.has(mime)) throw badRequest(`File type not allowed: ${mime || ext}`);

  let filename = path.basename(file.originalname).slice(-120) || `file${ext}`;
  let buffer = file.buffer;
  const originalSize = buffer.length;

  if (req.body?.voice === "1" && mime.startsWith("audio/")) {
    const converted = await toVoiceNote(buffer, ext);
    if (converted) {
      buffer = converted;
      mime = "audio/ogg";
      filename = `${path.parse(filename).name}.ogg`;
    }
  } else if (mime.startsWith("image/")) {
    const compressed = await compressImage(buffer, filename, mime);
    if (compressed) {
      buffer = compressed.buffer;
      mime = compressed.mime;
      filename = compressed.filename;
      logger.info(
        { originalSize, size: buffer.length, compressed: compressed.compressed },
        "Image compressed for upload",
      );
    }
  } else if (mime.startsWith("video/")) {
    const compressed = await compressVideo(buffer, filename);
    if (compressed) {
      buffer = compressed.buffer;
      mime = compressed.mime;
      filename = compressed.filename;
      logger.info(
        { originalSize, size: buffer.length, compressed: compressed.compressed },
        "Video compressed for upload",
      );
    }
  }

  const key = buildMediaKey("outbound", filename);
  await putObject(key, buffer, mime);

  const claims = { key, mime, filename, size: buffer.length };
  res.status(201).json({
    uploadToken: signUploadToken(user.id, claims),
    filename,
    mime,
    size: buffer.length,
    sendAs: classifyMedia(mime, buffer.length),
  });
});
