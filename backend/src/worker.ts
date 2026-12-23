import { Worker, type Job } from "bullmq";
import { config } from "./config.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { createRedis } from "./lib/redis.js";
import { ensureStorage } from "./lib/storage.js";
import {
  QUEUE,
  groupsExportEmailQueue,
  type BroadcastJob,
  type GroupsExportEmailJob,
  type InboundMediaJob,
  type OutboundJob,
  type WebhookJob,
} from "./queues/index.js";
import { markOutboundFailed, processOutbound } from "./services/outbound.js";
import { emitBroadcast, processBroadcast } from "./services/broadcasts.js";
import { processInboundMedia, processWebhook } from "./services/inbound.js";
import { sendGroupsExportEmail } from "./services/groupsExportEmail.js";

const isFinalAttempt = (job: Job) => job.attemptsMade >= (job.opts.attempts ?? 1);

async function main() {
  await ensureStorage();

  const outbound = new Worker<OutboundJob>(QUEUE.outbound, (job) => processOutbound(job.data.messageId), {
    connection: createRedis(),
    concurrency: 10,
    // Keeps us under the Cloud API per-number throughput limit.
    limiter: { max: config.WA_SEND_RATE_PER_SEC, duration: 1000 },
  });
  outbound.on("failed", async (job, err) => {
    if (job && isFinalAttempt(job)) await markOutboundFailed(job.data.messageId, err);
  });

  const broadcast = new Worker<BroadcastJob>(
    QUEUE.broadcast,
    (job) => processBroadcast(job.data.broadcastId, job.data.audience ?? "all"),
    {
    connection: createRedis(),
    concurrency: 2,
  });
  broadcast.on("failed", async (job, err) => {
    logger.error({ err, broadcastId: job?.data.broadcastId }, "Broadcast fan-out failed");
    if (job && isFinalAttempt(job)) {
      await prisma.broadcast.update({ where: { id: job.data.broadcastId }, data: { status: "FAILED" } });
      await emitBroadcast(job.data.broadcastId);
    }
  });

  const webhook = new Worker<WebhookJob>(
    QUEUE.webhook,
    (job) => processWebhook(job.data.payload, job.attemptsMade),
    { connection: createRedis(), concurrency: 5 },
  );

  const media = new Worker<InboundMediaJob>(
    QUEUE.inboundMedia,
    (job) => processInboundMedia(job.data.messageId, job.data.waMediaId),
    { connection: createRedis(), concurrency: 3 },
  );

  const groupsExport = new Worker<GroupsExportEmailJob>(
    QUEUE.groupsExportEmail,
    async (job) => {
      await sendGroupsExportEmail(job.data.trigger ?? "schedule");
    },
    { connection: createRedis(), concurrency: 1 },
  );

  // Daily groups Excel email (default 13:40 Asia/Colombo). Idempotent re-register.
  const existing = await groupsExportEmailQueue.getRepeatableJobs();
  for (const job of existing) {
    if (job.name === "daily") await groupsExportEmailQueue.removeRepeatableByKey(job.key);
  }
  await groupsExportEmailQueue.add(
    "daily",
    { trigger: "schedule" },
    {
      repeat: { pattern: config.GROUPS_EXPORT_CRON, tz: config.GROUPS_EXPORT_TZ },
      jobId: "groups-export-daily",
    },
  );
  logger.info(
    { cron: config.GROUPS_EXPORT_CRON, tz: config.GROUPS_EXPORT_TZ, to: config.GROUPS_EXPORT_EMAIL_TO || "(unset)" },
    "Groups export email schedule registered",
  );

  for (const w of [outbound, broadcast, webhook, media, groupsExport]) {
    w.on("error", (err) => logger.error({ err, queue: w.name }, "Worker error"));
  }
  logger.info({ dryRun: config.WA_DRY_RUN }, "Worker started");

  const shutdown = async () => {
    logger.info("Worker shutting down");
    await Promise.all([outbound, broadcast, webhook, media, groupsExport].map((w) => w.close()));
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  logger.fatal({ err }, "Worker failed to start");
  process.exit(1);
});
