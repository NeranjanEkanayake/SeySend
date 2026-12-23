import { assertClean } from "./guard.mjs";
import { prisma } from "../src/lib/prisma.ts";
import { config } from "../src/config.ts";
import assert from "node:assert/strict";
import { resolve } from "node:path";

assertClean();
assert.equal(resolve(prisma._engineConfig.dirname), resolve("lab-client"));
assert(!config.SMTP_HOST && !config.SMTP_USER && !config.SMTP_PASS && !config.S3_ENDPOINT);
assert(config.MEDIA_DIR === resolve("media"));
console.log("PASS isolated generated client, no inherited mail/storage settings, local media and mock transports");
