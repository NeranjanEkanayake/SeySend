import type { Request } from "express";
import type { Prisma } from "@prisma/client";

/**
 * Audit logging is disabled to avoid unbounded DB growth.
 * Keep the helper so call sites stay stable; re-enable writes here if needed later.
 */
export async function audit(
  _req: Request,
  _action: string,
  _entity?: { type: string; id: string },
  _meta?: Prisma.InputJsonValue,
): Promise<void> {
  // no-op
}
