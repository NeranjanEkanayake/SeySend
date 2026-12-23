import { Queue, Worker } from "bullmq";
import { config } from "./config.js";
import { prisma } from "./lib/prisma.js";
import { createRedis } from "./lib/redis.js";
import { enabled, hooksEnabled, submissionEnabled, syncEnabled, wabaId } from "./auth/templatePermissions.js";
import { pendingHint, acknowledgeHint } from "./queues/templateHints.js";
import { closeBudget } from "./whatsapp/templateBudget.js";
import { processSubmission, recoverInterrupted } from "./services/templateSubmission.js";
import { reconcile } from "./services/templateSync.js";
import { logger } from "./lib/logger.js";

// Dedicated process and small queues. No dependencies on the messaging worker's lifecycle.
export async function startTemplateWorker(heartbeat: () => void = () => {}) {
  if (!enabled()) return;
  const connection = createRedis();
  const options = {
    connection,
    defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: { age: 3600, count: 50 } },
  };
  const submit = new Queue("wa-template-submit", options);
  const sync = new Queue("wa-template-sync", options);
  const worker = new Worker(
    submit.name,
    async (job) => {
      if (submissionEnabled()) await processSubmission(job.data.id);
    },
    {
      connection,
      concurrency: 1,
      limiter: { max: 1, duration: 3000 },
    },
  );
  const monitor = new Worker(
    sync.name,
    async (job) => {
      if (job.data.wabaId !== wabaId) return;
      if (job.name === "webhook" && hooksEnabled()) {
        const generation = await pendingHint();
        if (generation) {
          await reconcile("webhook");
          await acknowledgeHint(generation);
        }
      }
      if (job.name === "schedule" && syncEnabled()) await reconcile("schedule");
    },
    { connection, concurrency: 1, limiter: { max: 1, duration: 30000 } },
  );
  const warn = () => logger.warn("Template background operation failed");
  connection.on("error", warn);
  for (const q of [submit, sync]) q.on("error", warn);
  for (const w of [worker, monitor]) w.on("error", warn);
  for (const w of [worker, monitor])
    w.on("failed", (job) => logger.warn({ jobId: job?.id }, "Template job failed"));
  let busy = false;
  async function tick() {
    if (busy || !enabled()) return;
    busy = true;
    try {
      await recoverInterrupted();
      if (submissionEnabled()) {
        const rows = await prisma.templateSubmission.findMany({
          where: { wabaId, state: "QUEUED" },
          select: { id: true },
          take: 20,
          orderBy: { createdAt: "asc" },
        });
        for (const { id } of rows) {
          const job = await submit.getJob(id);
          if (!job) await submit.add("create", { id }, { jobId: id });
          else if ((await job.isFailed()) && Date.now() - (job.finishedOn ?? 0) > 60_000) await job.retry();
        }
      }
      if (hooksEnabled() && (await pendingHint()))
        await sync.add("webhook", { wabaId }, { jobId: "hook-" + wabaId, removeOnFail: true });
      if (
        syncEnabled() &&
        (await connection.set(
          "templates:schedule:" + wabaId,
          "1",
          "EX",
          config.TEMPLATE_SYNC_MINUTES * 60,
          "NX",
        ))
      )
        await sync.add("schedule", { wabaId }, { jobId: "sync-" + wabaId, removeOnFail: true });
      if (await connection.set("templates:retention:" + wabaId, "1", "EX", 3600, "NX")) {
        const expired = await prisma.templateAudit.findMany({
          // Resolution and submission audits are part of the durable history.
          where: {
            wabaId,
            createdAt: { lt: new Date(Date.now() - 180 * 86400000) },
            NOT: [{ action: { startsWith: "owner." } }, { action: { startsWith: "submission." } }],
          },
          select: { id: true },
          take: 1000,
        });
        if (expired.length)
          await prisma.templateAudit.deleteMany({ where: { wabaId, id: { in: expired.map((r) => r.id) } } });
      }
      if (worker.isRunning() && monitor.isRunning() && connection.status === "ready") heartbeat();
    } catch {
      warn();
    } finally {
      busy = false;
    }
  }
  let active = tick();
  const timer = setInterval(() => {
    if (!busy) active = tick();
  }, 5000);
  const close = async () => {
    clearInterval(timer);
    await active;
    await Promise.all([worker.close(), monitor.close()]);
    await Promise.all([submit.close(), sync.close()]);
    await connection.quit();
    closeBudget();
    await prisma.$disconnect();
  };
  let closing: Promise<void> | undefined;
  return { tick, close: () => (closing ??= close()) };
}
