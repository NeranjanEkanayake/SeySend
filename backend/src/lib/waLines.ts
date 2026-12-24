import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { config } from "../config.js";
import { badRequest } from "./errors.js";
import { activePhoneNumberId } from "../services/conversations.js";

/** Postgres advisory lock IDs for atomic package-limit enforcement. */
export const LOCK_USER_SEATS = 40001;
export const LOCK_WA_LINES = 40003;

export function packageLimitsSummary() {
  return {
    name: config.PACKAGE_NAME,
    maxUsers: config.PACKAGE_MAX_USERS,
    maxActiveWaLines: config.PACKAGE_MAX_ACTIVE_WA_LINES,
  };
}

/**
 * Enforce max active WhatsApp lines inside a transaction using a Postgres advisory lock
 * so concurrent activation/creation attempts cannot exceed the package limit.
 */
export async function assertActiveWaLineLimit(
  tx: Prisma.TransactionClient,
  excludeLineId?: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_WA_LINES})`;
  const activeCount = await tx.waPhoneLine.count({
    where: {
      isActive: true,
      ...(excludeLineId ? { id: { not: excludeLineId } } : {}),
    },
  });
  if (activeCount >= config.PACKAGE_MAX_ACTIVE_WA_LINES) {
    throw badRequest(
      `Your ${config.PACKAGE_NAME} package supports up to ${config.PACKAGE_MAX_ACTIVE_WA_LINES} active WhatsApp numbers. Disable an existing number or contact Seyquanta Labs to upgrade your package.`,
    );
  }
}

/**
 * Ensure the configured primary Cloud API number exists in WaPhoneLine.
 * Does NOT auto-assign any employee — permissions must be explicitly granted.
 */
export async function ensureConfiguredWaLine() {
  const phoneNumberId = activePhoneNumberId();
  if (!phoneNumberId || phoneNumberId === "default") {
    return prisma.waPhoneLine.findMany({ orderBy: [{ isActive: "desc" }, { displayPhone: "asc" }] });
  }

  const displayPhone =
    config.WA_DISPLAY_PHONE?.trim() ||
    (config.WA_PHONE_NUMBER_ID ? `WhatsApp line ${config.WA_PHONE_NUMBER_ID.slice(-6)}` : "Company WhatsApp");

  const existing = await prisma.waPhoneLine.findUnique({ where: { phoneNumberId } });
  if (!existing) {
    const activeCount = await prisma.waPhoneLine.count({ where: { isActive: true } });
    if (activeCount < config.PACKAGE_MAX_ACTIVE_WA_LINES) {
      await prisma.waPhoneLine.create({
        data: {
          phoneNumberId,
          wabaId: config.WA_BUSINESS_ACCOUNT_ID || null,
          displayPhone,
          label: "Primary",
          status: "CONNECTED",
          isActive: true,
        },
      });
    }
  } else if (config.WA_DISPLAY_PHONE?.trim() || (config.WA_BUSINESS_ACCOUNT_ID && !existing.wabaId)) {
    await prisma.waPhoneLine.update({
      where: { id: existing.id },
      data: {
        ...(config.WA_DISPLAY_PHONE?.trim() ? { displayPhone: config.WA_DISPLAY_PHONE.trim() } : {}),
        ...(!existing.wabaId && config.WA_BUSINESS_ACCOUNT_ID ? { wabaId: config.WA_BUSINESS_ACCOUNT_ID } : {}),
      },
    });
  }

  return prisma.waPhoneLine.findMany({ orderBy: [{ isActive: "desc" }, { displayPhone: "asc" }] });
}

export interface ResolvedLineCredentials {
  phoneNumberId: string;
  wabaId: string | null;
  accessToken: string;
}

/**
 * Resolve an active, send-capable WhatsApp line and its server-side credentials.
 * Never falls back to a different phone number.
 */
export async function resolveLineForSend(phoneNumberId: string): Promise<ResolvedLineCredentials> {
  if (!phoneNumberId || phoneNumberId === "default") {
    if (config.WA_DRY_RUN) {
      return {
        phoneNumberId: phoneNumberId || "default",
        wabaId: config.WA_BUSINESS_ACCOUNT_ID || null,
        accessToken: config.WA_ACCESS_TOKEN,
      };
    }
    throw badRequest("No WhatsApp business number is configured for this conversation");
  }

  const line = await prisma.waPhoneLine.findUnique({ where: { phoneNumberId } });
  if (!line) {
    // Allow synthetic dry-run / configured single-line test environments where WaPhoneLine wasn't pre-seeded
    if (phoneNumberId === config.WA_PHONE_NUMBER_ID) {
      return {
        phoneNumberId,
        wabaId: config.WA_BUSINESS_ACCOUNT_ID || null,
        accessToken: config.WA_ACCESS_TOKEN,
      };
    }
    throw badRequest("This WhatsApp business number is not configured");
  }
  if (!line.isActive || line.status === "DISCONNECTED") {
    throw badRequest("This WhatsApp business number is currently disabled or disconnected");
  }

  const key = line.credentialKey?.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "");
  const envToken = key ? process.env[`WA_ACCESS_TOKEN_${key}`] : undefined;
  const accessToken = envToken || config.WA_ACCESS_TOKEN;

  return {
    phoneNumberId: line.phoneNumberId,
    wabaId: line.wabaId || config.WA_BUSINESS_ACCOUNT_ID || null,
    accessToken,
  };
}

export function serializeWaLine(line: {
  id: string;
  phoneNumberId: string;
  wabaId?: string | null;
  displayPhone: string;
  label: string | null;
  department?: string | null;
  status?: string;
  isActive: boolean;
  disabledAt?: Date | null;
}) {
  return {
    id: line.id,
    phoneNumberId: line.phoneNumberId,
    wabaId: line.wabaId ?? null,
    displayPhone: line.displayPhone,
    label: line.label,
    department: line.department ?? null,
    status: line.status ?? (line.isActive ? "CONNECTED" : "DISCONNECTED"),
    isActive: line.isActive,
    disabledAt: line.disabledAt ?? null,
  };
}
