import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { Observable } from "rxjs";
import type { Request } from "express";
import type { AuthenticatedUser } from "@common/auth/types";
import { auditContext } from "./audit-context";

/**
 * Wraps each request handler in an AsyncLocalStorage audit context carrying the
 * real BDI when the request is impersonating (request.user.impersonator). Every
 * audit write made during the request — whether via the AuditInterceptor or a
 * direct AuditService.record() call deep in a service — then inherits the
 * `impersonatedBy` attribution, so impersonated writes never lose the BDI link
 * regardless of which code path records them.
 *
 * Runs after SessionGuard (which populates request.user). Registered as the
 * outermost audit interceptor so it also wraps the AuditInterceptor's own write.
 */
@Injectable()
export class AuditContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const impersonatedBy = request.user?.impersonator?.sub ?? null;
    return new Observable((subscriber) =>
      auditContext.run({ impersonatedBy }, () => next.handle().subscribe(subscriber)),
    );
  }
}
