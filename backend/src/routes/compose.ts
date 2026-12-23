import { z } from "zod";
import { verifyUploadToken } from "../auth/tokens.js";
import { badRequest } from "../lib/errors.js";
import type { ComposeInput } from "../services/outbound.js";

export const composeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), body: z.string().trim().min(1).max(4096) }),
  z.object({
    kind: z.literal("media"),
    uploadToken: z.string().min(1),
    caption: z.string().trim().max(1024).optional(),
  }),
  z.object({
    kind: z.literal("template"),
    name: z.string().min(1).max(512),
    language: z.string().min(2).max(15),
    params: z.array(z.string().max(1024)).max(20).optional(),
  }),
]);

export function toComposeInput(userId: string, raw: unknown): ComposeInput {
  const input = composeSchema.parse(raw);
  if (input.kind !== "media") return input;
  try {
    return { kind: "media", media: verifyUploadToken(userId, input.uploadToken), caption: input.caption };
  } catch {
    throw badRequest("Upload expired or invalid. Please attach the file again.");
  }
}
