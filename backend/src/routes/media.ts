import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { notFound, unauthorized } from "../lib/errors.js";
import { getObjectStream } from "../lib/storage.js";
import { verifyMediaToken } from "../auth/tokens.js";

/** Streams private media using short-lived signed links (issued only to users allowed to see it). */
export const mediaRouter = Router();

mediaRouter.get("/:kind/:id", async (req, res) => {
  const { kind, id } = z
    .object({ kind: z.enum(["message", "broadcast"]), id: z.string().min(1) })
    .parse(req.params);
  const token = typeof req.query.token === "string" ? req.query.token : "";

  let claims;
  try {
    claims = verifyMediaToken(token);
  } catch {
    throw unauthorized("Link expired");
  }
  if (claims.id !== id || claims.kind !== kind) throw unauthorized();

  const record =
    kind === "message"
      ? await prisma.message.findUnique({ where: { id }, select: { mediaKey: true, mediaFilename: true, mediaMime: true } })
      : await prisma.broadcast.findUnique({ where: { id }, select: { mediaKey: true, mediaFilename: true, mediaMime: true } });
  if (!record?.mediaKey) throw notFound();

  const obj = await getObjectStream(record.mediaKey);
  const rawName = record.mediaFilename ?? "file";
  const safeName = rawName.replace(/[\r\n"\\]/g, "_").replace(/[^\w.\- ()[\]]+/g, "_").slice(0, 120) || "file";
  res.setHeader("Content-Type", record.mediaMime ?? "application/octet-stream");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (obj.contentLength) res.setHeader("Content-Length", String(obj.contentLength));
  // Match token lifetime; private so shared caches don't keep capability URLs' payloads.
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader("Content-Disposition", `inline; filename="${safeName}"`);
  obj.stream.pipe(res);
});
