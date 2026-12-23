import nodemailer from "nodemailer";
import { config } from "../config.js";
import { logger } from "../lib/logger.js";
import { buildGroupsExcelWorkbook } from "./groupsExport.js";

function smtpConfigured(): boolean {
  return !!(config.SMTP_HOST && config.SMTP_USER && config.SMTP_PASS && config.GROUPS_EXPORT_EMAIL_TO);
}

/** Build the groups workbook and email it. No-ops with a warning if SMTP is not configured. */
export async function sendGroupsExportEmail(trigger: "schedule" | "manual" = "schedule"): Promise<void> {
  if (!smtpConfigured()) {
    logger.warn(
      { trigger },
      "Groups export email skipped — set SMTP_HOST, SMTP_USER, SMTP_PASS, GROUPS_EXPORT_EMAIL_TO",
    );
    return;
  }

  const buffer = await buildGroupsExcelWorkbook();
  const stamp = new Date().toLocaleString("en-CA", {
    timeZone: "Asia/Colombo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).replace(/[/:,]/g, "-").replace(/\s+/g, "_");
  const filename = `seysend_groups_backup_${stamp}.xlsx`;

  const transporter = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    auth: {
      user: config.SMTP_USER,
      pass: config.SMTP_PASS,
    },
  });

  const to = config.GROUPS_EXPORT_EMAIL_TO;
  const from = config.SMTP_FROM || config.SMTP_USER;

  await transporter.sendMail({
    from,
    to,
    subject: `SeySend — groups backup (${stamp.replace(/_/g, " ")})`,
    text: [
      "Attached is the automated SeySend groups Excel backup.",
      "",
      "Active groups appear first; archived groups are listed at the bottom.",
      `Trigger: ${trigger}`,
      "Timezone: Asia/Colombo",
      "",
      "— SeySend",
    ].join("\n"),
    attachments: [
      {
        filename,
        content: buffer,
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
    ],
  });

  logger.info({ to, filename, trigger, bytes: buffer.length }, "Groups export email sent");
}
