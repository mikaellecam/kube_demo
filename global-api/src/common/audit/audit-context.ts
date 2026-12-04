import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-request audit context. Carries the real BDI behind an impersonated
 * request so that AuditService.record() can stamp `impersonatedBy` even on
 * direct, service-level audit writes that never pass it explicitly (e.g.
 * spending-entity deletes, student creation). Populated by the
 * AuditContextInterceptor; read as a fallback by AuditService.
 */
export interface AuditContext {
  /** Real BDI when the current request is impersonating; null otherwise. */
  impersonatedBy: string | null;
}

export const auditContext = new AsyncLocalStorage<AuditContext>();
