import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from "@nestjs/common";
import type { Request } from "express";
import type { AuthenticatedUser } from "@common/auth/types";

/**
 * Lightweight per-user sliding-window rate limit for the member-card endpoints:
 * caps token minting (student polling) and scanning (staff probing many eventIds
 * against one live token). In-memory / per-instance — good enough for one API
 * node; for a multi-replica deployment swap this for `@nestjs/throttler` backed
 * by a shared store (Redis).
 */
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 60; // ≫ the 15s student poll (4/min) + normal scanning

@Injectable()
export class MemberCardRateGuard implements CanActivate {
  private readonly hits = new Map<string, number[]>();

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const sub = req.user?.sub ?? req.ip ?? "anon";
    const key = `${sub}:${req.method}:${req.path}`;
    const now = Date.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
    if (recent.length >= MAX_PER_WINDOW) {
      throw new HttpException(
        "Trop de requêtes, réessaie dans un instant.",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}
