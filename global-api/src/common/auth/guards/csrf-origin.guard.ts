import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import type { Request } from "express";

/** Verbs that can change state. Safe verbs carry no CSRF risk. */
const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Normalise an origin for comparison: origins are case-insensitive in scheme
 * and host, and a trailing slash is not part of an origin.
 */
function normalise(origin: string): string {
  return origin.trim().toLowerCase().replace(/\/+$/, "");
}

/**
 * Origins allowed to make state-changing calls. Derived from the same
 * FRONTEND_URL that main.ts feeds to `enableCors`, deliberately — if the CORS
 * allowlist and the CSRF allowlist disagree you get failures that look like
 * random 403s on some endpoints only.
 */
function allowedOrigins(): string[] {
  const frontend = process.env.FRONTEND_URL || "http://localhost:5173";
  return [normalise(frontend)];
}

/**
 * Reject cross-site state-changing requests (CSRF).
 *
 * Why this is needed at all: the session cookie is `SameSite=None; Secure`
 * because the dashboard and the API sit on different eTLD+1 domains, so the
 * browser attaches it to *any* cross-site request. CORS does not help — it
 * governs whether script may read the *response*, not whether the request is
 * sent, and a plain HTML form POST is a "simple request" that triggers no
 * preflight at all. NestJS registers `express.urlencoded({ extended: true })`
 * globally, so such a form body is fully parsed, nested fields included. Without
 * this guard any authenticated staff member visiting a hostile page could be
 * made to approve an expense report or grant permissions.
 *
 * The rules:
 * - Safe verbs (GET/HEAD/OPTIONS) always pass — no state changes.
 * - No `Origin` header → pass. This is not a browser doing a cross-site write:
 *   browsers always send `Origin` on cross-origin POST/PUT/PATCH/DELETE,
 *   including form submissions. It is the native mobile app, which sets
 *   `credentials: "omit"` and attaches the session by hand — it carries no
 *   ambient authority for an attacker to ride.
 * - `Origin: null` → REJECT. It is a *present* header, reachable from sandboxed
 *   iframes and some redirect chains, i.e. an attacker-controllable position.
 *   It must never be conflated with an absent header.
 * - Anything else must match the dashboard origin (or the app's own `bdi://`
 *   scheme, which no web page can ever occupy).
 *
 * Registered ahead of SessionGuard so a forged write is refused before it costs
 * a session lookup. better-auth's own `/api/auth/*` routes never reach this —
 * they are terminal Express middleware mounted before the Nest router in
 * main.ts, and better-auth applies its own origin checks there.
 */
@Injectable()
export class CsrfOriginGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== "http") return true;

    const request = context.switchToHttp().getRequest<Request>();
    if (!UNSAFE_METHODS.has(request.method.toUpperCase())) return true;

    const origin = request.headers.origin;
    if (origin === undefined) return true;

    const lowered = origin.trim().toLowerCase();
    // The mobile deep-link scheme. Inert in practice (the app sends no Origin),
    // kept so a future WebView or dev-proxy path cannot lock the app out. No web
    // page can occupy a custom-scheme origin, so this grants an attacker nothing.
    // Tested before `normalise`, whose trailing-slash strip would reduce the
    // bare origin "bdi://" to "bdi:" and never match.
    if (lowered.startsWith("bdi://")) return true;
    if (allowedOrigins().includes(normalise(lowered))) return true;

    throw new ForbiddenException({
      code: "UNTRUSTED_ORIGIN",
      message: "Origine non autorisée.",
    });
  }
}
