import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";

/** Default primary business phone number ID from server config. */
export const activePhoneNumberId = () => config.WA_PHONE_NUMBER_ID || "default";

export function getOrCreateConversation(contactId: string, waPhoneNumberId?: string) {
  const targetPhoneId = waPhoneNumberId || activePhoneNumberId();
  return prisma.conversation.upsert({
    where: { contactId_waPhoneNumberId: { contactId, waPhoneNumberId: targetPhoneId } },
    create: { contactId, waPhoneNumberId: targetPhoneId },
    update: {},
    include: { contact: true },
  });
}

const WINDOW_MS = 24 * 3600_000;

/** Free-form (non-template) messages are only allowed within 24h of the user's last inbound message (UTC). */
export function isWindowOpen(lastInboundAt: Date | null | undefined): boolean {
  return !!lastInboundAt && Date.now() - lastInboundAt.getTime() < WINDOW_MS;
}

/** Absolute expiry instant for the customer service window, or null if never opened. */
export function windowExpiresAt(lastInboundAt: Date | null | undefined): Date | null {
  if (!lastInboundAt) return null;
  return new Date(lastInboundAt.getTime() + WINDOW_MS);
}

export function fillTemplateParams(params: string[] | undefined, contactName: string | null): string[] {
  return (params ?? []).map((p) => p.replaceAll("{{name}}", contactName?.trim() || "Customer"));
}
