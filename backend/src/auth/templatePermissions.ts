import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { forbidden } from "../lib/errors.js";
import type { AuthUser } from "./middleware.js";

export const wabaId = config.WA_BUSINESS_ACCOUNT_ID;
export const enabled = () => config.TEMPLATE_MANAGEMENT_ENABLED && /^\d+$/.test(wabaId);
export const submissionEnabled = () =>
  enabled() &&
  config.TEMPLATE_SUBMISSION_ENABLED &&
  !config.WA_DRY_RUN &&
  config.WA_GRAPH_VERSION === "v26.0";
export const syncEnabled = () => enabled() && config.TEMPLATE_STATUS_SYNC_ENABLED && !config.WA_DRY_RUN;
export const hooksEnabled = () => enabled() && config.TEMPLATE_STATUS_WEBHOOK_ENABLED && !config.WA_DRY_RUN;

export async function capabilities(user: Pick<AuthUser, "id" | "role">) {
  if (!enabled() || user.role === "STAFF") return null;
  const owner = user.role === "OWNER";
  const grant = owner
    ? { canEdit: true, canSubmit: true }
    : await prisma.templatePermission.findUnique({
        where: { wabaId_userId: { wabaId, userId: user.id } },
      });
  if (!grant) return null;
  return { owner, edit: grant.canEdit, submit: grant.canSubmit && submissionEnabled(), sync: syncEnabled() };
}

// Optional navigation hint. Never make authentication depend on management tables.
export async function navigation(user: Pick<AuthUser, "id" | "role">) {
  if (!enabled() || user.role === "STAFF") return {};
  let timer: NodeJS.Timeout | undefined;
  try {
    const allowed = await Promise.race([
      capabilities(user),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 300);
      }),
    ]);
    return allowed ? { templateManagement: true } : {};
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
  }
}

export async function authorize(user: AuthUser, permission?: "owner" | "edit" | "submit" | "sync") {
  if (user.role === "STAFF") {
    throw forbidden("Template management is only available to Owners and authorized Admins.");
  }
  const rights = await capabilities(user);
  if (!rights) {
    throw forbidden("You do not have permission to access template management. Ask an Owner to grant access.");
  }
  if (permission && !rights[permission]) {
    if (permission === "submit") {
      if (config.WA_DRY_RUN) {
        throw forbidden("Template submission is unavailable while WhatsApp dry-run mode is enabled.");
      }
      if (!config.TEMPLATE_SUBMISSION_ENABLED) {
        throw forbidden("Template submission is currently disabled in server configuration.");
      }
      if (config.WA_GRAPH_VERSION !== "v26.0") {
        throw forbidden("Template submission requires WhatsApp Graph API v26.0.");
      }
      throw forbidden("You do not have permission to submit templates to Meta. Ask an Owner to grant Submit access.");
    }
    if (permission === "edit") {
      throw forbidden("You do not have permission to create or edit template drafts. Ask an Owner to grant Edit access.");
    }
    if (permission === "sync") {
      throw forbidden("Template status synchronization is currently disabled in server configuration.");
    }
    throw forbidden("Only an Owner can perform this action.");
  }
  return rights;
}

export async function mayExecute(id: string) {
  if (!submissionEnabled()) return false;
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, isActive: true, role: true } });
  return !!(user?.isActive && (await capabilities(user))?.submit);
}
