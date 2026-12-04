import { ForbiddenException } from "@nestjs/common";
import type { Request } from "express";

/**
 * Refuse a session-state switch that does not come from the dashboard itself.
 *
 * Stricter than the global CsrfOriginGuard on purpose: these routes rewrite
 * what the caller's SESSION resolves to (impersonation, acting for an A&C), so
 * they must be reachable from the dashboard page only. A request with no Origin
 * at all, which is what the mobile app's bearer client sends, is refused too:
 * a phone session must never be switched into an A&C one.
 */
export function assertDashboardOrigin(req: Request): void {
  const allowed = process.env.FRONTEND_URL;
  const origin = req.headers.origin;
  const norm = (s: string) => s.replace(/\/+$/, "");
  if (!allowed || typeof origin !== "string" || norm(origin) !== norm(allowed)) {
    throw new ForbiddenException("Origine non autorisée.");
  }
}
