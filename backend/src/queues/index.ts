import { Queue } from "bullmq";
import { createRedis } from "../lib/redis.js";

export const QUEUE = {
  outbound: "wa-outbound",
  broadcast: "wa-broadcast",
  webhook: "wa-webhook",
  inboundMedia: "wa-inbound-media",
  groupsExportEmail: "groups-export-email",
} as const;

export interface OutboundJob {
  messageId: string;
}
/** `outside_window` = templates only to members who cannot receive free-form (saves Meta charges). */
export type BroadcastAudience = "all" | "outside_window";

export interface BroadcastJob {
  broadcastId: string;
  audience?: BroadcastAudience;
}
export interface WebhookJob {
  payload: unknown;
}
export interface InboundMediaJob {
  messageId: string;
  waMediaId: string;
}
export interface GroupsExportEmailJob {
  trigger: "schedule" | "manual";
}

const connection = createRedis();

const defaultJobOptions = {
  attempts: 5,
  backoff: { type: "exponential" as const, delay: 5_000 },
  removeOnComplete: { age: 24 * 3600, count: 10_000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

export const outboundQueue = new Queue<OutboundJob>(QUEUE.outbound, { connection, defaultJobOptions });
export const broadcastQueue = new Queue<BroadcastJob>(QUEUE.broadcast, {
  connection,
  defaultJobOptions: { ...defaultJobOptions, attempts: 3 },
});
export const webhookQueue = new Queue<WebhookJob>(QUEUE.webhook, { connection, defaultJobOptions });
export const inboundMediaQueue = new Queue<InboundMediaJob>(QUEUE.inboundMedia, {
  connection,
  defaultJobOptions,
});
export const groupsExportEmailQueue = new Queue<GroupsExportEmailJob>(QUEUE.groupsExportEmail, {
  connection,
  defaultJobOptions: { ...defaultJobOptions, attempts: 3 },
});
