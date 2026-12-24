import "dotenv/config";
import { z } from "zod";

const bool = z
  .string()
  .optional()
  .transform((v) => v === "true" || v === "1");

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().default(4000),
  TRUST_PROXY: z.coerce.number().default(0),
  LOG_LEVEL: z.string().default("info"),
  PUBLIC_API_URL: z.string().url(),
  CORS_ORIGINS: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean)),

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),

  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_MEDIA_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL_MIN: z.coerce.number().default(15),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(30),

  WA_DRY_RUN: bool,
  WA_GRAPH_VERSION: z.string().default("v26.0"),
  WA_PHONE_NUMBER_ID: z.string().default(""),
  /** Optional E.164 display for the primary line shown when assigning staff (e.g. +94771234567). */
  WA_DISPLAY_PHONE: z.string().default(""),
  WA_BUSINESS_ACCOUNT_ID: z.string().default(""),
  WA_ACCESS_TOKEN: z.string().default(""),
  WA_APP_SECRET: z.string().default(""),
  WA_WEBHOOK_VERIFY_TOKEN: z.string().min(8),
  WA_SEND_RATE_PER_SEC: z.coerce.number().default(20),
  TEMPLATE_MANAGEMENT_ENABLED: bool,
  TEMPLATE_SUBMISSION_ENABLED: bool,
  TEMPLATE_STATUS_SYNC_ENABLED: bool,
  TEMPLATE_STATUS_WEBHOOK_ENABLED: bool,
  TEMPLATE_SYNC_MINUTES: z.coerce.number().int().min(5).max(1440).catch(30),

  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  MEDIA_DIR: z.string().default("./data/media"),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default("auto"),
  S3_BUCKET: z.string().default("seysend-media"),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool,

  MAX_UPLOAD_MB: z.coerce.number().default(100),
  /** ISO country used when staff enter local numbers without a country code. */
  DEFAULT_PHONE_COUNTRY: z.string().length(2).default("LK"),

  /** Server-side package limits (single source of truth; not editable by customers). */
  PACKAGE_NAME: z.string().default("Enterprise 40 Plus"),
  PACKAGE_MAX_USERS: z.coerce.number().int().min(1).default(40),
  PACKAGE_MAX_ACTIVE_WA_LINES: z.coerce.number().int().min(1).default(3),

  /** Daily groups Excel email (optional — skipped when SMTP is incomplete). */
  SMTP_HOST: z.string().optional().default(""),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_SECURE: bool,
  SMTP_USER: z.string().optional().default(""),
  SMTP_PASS: z.string().optional().default(""),
  SMTP_FROM: z.string().optional().default(""),
  /** Comma-separated recipients for the scheduled groups Excel. */
  GROUPS_EXPORT_EMAIL_TO: z.string().optional().default(""),
  /** Cron in the given timezone — default 10:00 PM Sri Lanka. */
  GROUPS_EXPORT_CRON: z.string().default("0 22 * * *"),
  GROUPS_EXPORT_TZ: z.string().default("Asia/Colombo"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = parsed.data;

if (config.NODE_ENV === "production" && !config.WA_DRY_RUN) {
  const missing = (
    ["WA_PHONE_NUMBER_ID", "WA_BUSINESS_ACCOUNT_ID", "WA_ACCESS_TOKEN", "WA_APP_SECRET"] as const
  ).filter((k) => !config[k]);
  if (missing.length) {
    console.error(`Missing WhatsApp configuration: ${missing.join(", ")}`);
    process.exit(1);
  }
}

if (config.STORAGE_DRIVER === "s3" && (!config.S3_ACCESS_KEY || !config.S3_SECRET_KEY)) {
  console.error("STORAGE_DRIVER=s3 requires S3_ACCESS_KEY and S3_SECRET_KEY");
  process.exit(1);
}

if (config.NODE_ENV === "production" && config.WA_DRY_RUN) {
  console.warn("WARNING: WA_DRY_RUN is enabled in production. No WhatsApp messages will be sent.");
}

if (config.NODE_ENV === "production") {
  // Block only obvious placeholders — do not reject strong random secrets.
  const weak = [/change-me/i, /changeme/i, /replace-me/i, /your-secret/i, /example\.com/i];
  for (const key of ["JWT_ACCESS_SECRET", "JWT_MEDIA_SECRET"] as const) {
    const val = config[key];
    if (weak.some((re) => re.test(val)) || val.length < 40) {
      console.error(
        `Unsafe ${key} in production. Generate with: node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`,
      );
      process.exit(1);
    }
  }
}
