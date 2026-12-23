import { prisma } from "./prisma.js";
import { config } from "../config.js";
import { activePhoneNumberId } from "../services/conversations.js";

/** Ensure the configured Cloud API number exists as a selectable line for staff assignment. */
export async function ensureConfiguredWaLine() {
  const phoneNumberId = activePhoneNumberId();
  if (!phoneNumberId || phoneNumberId === "default") {
    return prisma.waPhoneLine.findMany({ where: { isActive: true }, orderBy: { displayPhone: "asc" } });
  }

  const displayPhone =
    config.WA_DISPLAY_PHONE?.trim() ||
    (config.WA_PHONE_NUMBER_ID ? `WhatsApp line ${config.WA_PHONE_NUMBER_ID.slice(-6)}` : "Company WhatsApp");

  const line = await prisma.waPhoneLine.upsert({
    where: { phoneNumberId },
    create: {
      phoneNumberId,
      displayPhone,
      label: "Primary",
      isActive: true,
    },
    update: {
      displayPhone: config.WA_DISPLAY_PHONE?.trim() || undefined,
      isActive: true,
    },
  });

  // One-line setups: grant the primary number to staff who were created before assignments existed.
  const unassignedStaff = await prisma.user.findMany({
    where: { role: "STAFF", isActive: true, waAccess: { none: {} } },
    select: { id: true },
  });
  if (unassignedStaff.length) {
    await prisma.userWaAccess.createMany({
      data: unassignedStaff.map((u) => ({ userId: u.id, waPhoneLineId: line.id })),
      skipDuplicates: true,
    });
  }

  return prisma.waPhoneLine.findMany({ where: { isActive: true }, orderBy: { displayPhone: "asc" } });
}

export function serializeWaLine(line: {
  id: string;
  phoneNumberId: string;
  displayPhone: string;
  label: string | null;
  isActive: boolean;
}) {
  return {
    id: line.id,
    phoneNumberId: line.phoneNumberId,
    displayPhone: line.displayPhone,
    label: line.label,
    isActive: line.isActive,
  };
}
