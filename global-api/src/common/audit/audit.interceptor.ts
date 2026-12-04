import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Observable, tap } from "rxjs";
import type { Request } from "express";
import { AuditService, type AuditAction } from "./audit.service";
import { AUDIT_KEY, type AuditMetadata } from "./audit.decorator";
import type { AuthenticatedUser } from "@common/auth/types";

const VERB_TO_ACTION: Record<string, AuditAction | undefined> = {
  POST: "CREATE",
  PATCH: "UPDATE",
  PUT: "UPDATE",
  DELETE: "DELETE",
};

/**
 * Never kept in the audit trail: PII (e.g. NDF reimbursement details), and a
 * vendor's bureau-only notes (GENERAL-178).
 */
const SENSITIVE_KEYS = new Set(["iban", "address", "postalCode", "city", "restrictedNotes"]);

export function redactSensitive(
  obj: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!obj) return obj;
  let touched = false;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (SENSITIVE_KEYS.has(key)) {
      out[key] = "[redacted]";
      touched = true;
    } else {
      out[key] = value;
    }
  }
  return touched ? out : obj;
}

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AuditInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const meta = this.reflector.getAllAndOverride<AuditMetadata | undefined>(AUDIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!meta) return next.handle();

    const request = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const user = request.user;

    return next.handle().pipe(
      tap((response) => {
        if (!user) return;
        const action = meta.action ?? VERB_TO_ACTION[request.method] ?? "UPDATE";

        const entityId = this.resolveEntityId(meta, request, response);
        if (!entityId) {
          // Never drop an audited action in silence. A route decorated @Audit
          // reads as audited, so an unresolvable id must be a visible defect
          // rather than a missing row nobody discovers until an investigation
          // needs it. Mark genuinely id-less writes `singleton: true`.
          this.logger.warn(
            `@Audit on ${request.method} ${request.url} (entityType "${meta.entityType}") ` +
              "resolved no entityId — nothing was recorded. Add idFrom/paramName, " +
              "or singleton: true if the write has no single entity id.",
          );
          return;
        }

        const changes = this.captureChanges(action, request, response);

        void this.audit.record({
          // Under impersonation `user` is the impersonated (effective) actor;
          // attribute the action to them but record the real BDI behind it.
          userId: user.sub,
          entityType: meta.entityType,
          entityId,
          action,
          changes,
          impersonatedBy: user.impersonator?.sub ?? null,
        });
      }),
    );
  }

  private resolveEntityId(meta: AuditMetadata, request: Request, response: unknown): string | null {
    if (meta.idFrom === "param") {
      const name = meta.paramName ?? "id";
      const value = request.params[name];
      return typeof value === "string" ? value : null;
    }
    // A singleton or collection write: the entityType IS the entity. Checked
    // before the response probe so an array or id-less body can't fall through.
    if (meta.singleton) return meta.entityType;
    if (response && typeof response === "object" && "id" in response) {
      const id = (response as { id?: unknown }).id;
      return typeof id === "string" ? id : null;
    }
    // Fallback to URL parameter — useful for DELETE / archive style endpoints.
    const fallback = request.params.id;
    return typeof fallback === "string" ? fallback : null;
  }

  private captureChanges(
    action: AuditAction,
    request: Request,
    response: unknown,
  ): Record<string, unknown> | null {
    if (action === "DELETE") return null;
    const body = (request.body as Record<string, unknown>) ?? null;
    if (action === "CREATE") {
      const source =
        response && typeof response === "object" ? (response as Record<string, unknown>) : body;
      return redactSensitive(source);
    }
    return redactSensitive(body);
  }
}
