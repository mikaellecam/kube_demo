import { SetMetadata } from "@nestjs/common";
import type { AuditAction } from "./audit.service";

export const AUDIT_KEY = "audit";

export interface AuditMetadata {
  entityType: string;
  /**
   * Optional override; the interceptor defaults action by HTTP verb:
   *   POST   → CREATE
   *   PATCH/PUT → UPDATE
   *   DELETE → DELETE
   */
  action?: AuditAction;
  /** Reads the entity id from a response field (default: "id") */
  idFrom?: "response" | "param";
  /** Param name when idFrom = "param" (default: "id") */
  paramName?: string;
  /**
   * The route writes a singleton or a collection with no single entity id — an
   * app-settings blob, a reorder that returns an array, a paired cash transfer.
   * Records `entityType` as the entity id so the action is still logged.
   *
   * Set this deliberately. Without it, a route whose response has no top-level
   * `id` and whose path has no matching param resolves to null, and the
   * interceptor used to drop the row silently — so seven decorated mutating
   * routes (legal documents, app settings, the cotisation payment URL, three
   * reorders, the cash transfer) looked audited and wrote nothing at all.
   */
  singleton?: boolean;
}

/**
 * Mark a controller handler for audit logging. Usage:
 *   @Audit({ entityType: "organization" })
 *   @Post()
 *   create(...) { ... }
 */
export const Audit = (metadata: AuditMetadata) => SetMetadata(AUDIT_KEY, metadata);
