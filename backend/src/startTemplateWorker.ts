import { startTemplateWorker } from "./templateWorker.js";
import { logger } from "./lib/logger.js";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const heartbeat = () =>
  writeFileSync(join(tmpdir(), "template-worker.heartbeat"), String(process.pid), { mode: 0o600 });
async function main() {
  const worker = await startTemplateWorker(heartbeat);
  // Stay healthy and idle when the profile is provisioned ahead of activation.
  if (!worker) heartbeat();
  const idle = !worker ? setInterval(heartbeat, 10000) : undefined;
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(idle);
    const limit = setTimeout(() => process.exit(1), 115000);
    try {
      await worker?.close();
    } catch {
      logger.error("Template worker shutdown failed");
      process.exitCode = 1;
    } finally {
      clearTimeout(limit);
      process.exit(process.exitCode ?? 0);
    }
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
await main().catch(() => {
  logger.error("Template worker failed to start");
  process.exit(1);
});
