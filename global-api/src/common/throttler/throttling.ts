import { Injectable, type ExecutionContext } from "@nestjs/common";
import { SkipThrottle, Throttle, ThrottlerGuard, seconds } from "@nestjs/throttler";
import type { ThrottlerOptions } from "@nestjs/throttler";
import { envInt } from "@common/config/env";
import type { AuthenticatedUser } from "@common/auth/types";

/**
 * Rate limiting runs in two passes, because neither key works alone here.
 *
 * Keying only on IP is wrong: every student is behind campus NAT, so one egress
 * address covers the whole school and any limit strict enough to stop an abuser
 * would lock everyone out at once. Keying only on the user is also wrong: an
 * unauthenticated flood has no user, and SessionGuard *rejects* it before a
 * user-keyed guard would ever see it — leaving the expensive session lookup
 * itself unprotected, which is precisely the request you want to shed cheapest.
 *
 * So: an IP pass runs BEFORE authentication with limits loose enough for a
 * whole campus but tight enough to stop one host, and a user pass runs AFTER
 * authentication with the limits that actually matter. Authenticated traffic is
 * subject to both; unauthenticated traffic only to the first.
 */
const USER_TIERS = [
  { name: "burst", ttl: seconds(10), limit: 50 },
  { name: "sustained", ttl: seconds(60), limit: 300 },
];

/**
 * Sized for a NAT'd campus, not one person. This is a blast-radius cap.
 *
 * HOW BIG A CAMPUS: `session.ipAddress` shows one RENATER address
 * (193.50.192.74) with an order of magnitude more sessions than any residential
 * IP. Campus wifi really is a single bucket, so these numbers are "the whole
 * school at once", never "per student".
 *
 * WHY THEY WERE RAISED (2026-09-03), from 300/10s and 2000/60s:
 *
 * The scenario that breaks the old values is our own push notifications. A
 * broadcast wakes ~500 phones; say 300 open the app within a minute, and each
 * cold start costs roughly ten API calls (get-session, /api/me, feed, events,
 * notifications, …). That is ~3000 requests in 60s, front-loaded, so a peak
 * near 150 req/s. Against 300-per-10s (30/s) the campus locks itself out, and
 * the app's own broadcast is the trigger. A rentrée login rush has the same
 * shape, more spread out.
 *
 * These are the CAMPUS ceiling. The control that stops one abuser is the
 * user-keyed tier above (300/min), which needs authentication, plus Traefik's
 * `api-ratelimit` at 12000/min as the outer volumetric backstop. Deliberately
 * kept below that Traefik value so the app answers with its own French message
 * rather than a bare edge 429.
 *
 * Env-tunable on purpose: a rentrée should be survivable with a compose env
 * change and a restart, not a code change and a CI round trip.
 */
const IP_TIERS = [
  { name: "ip-burst", ttl: seconds(10), limit: envInt("THROTTLE_IP_BURST", 2_000) },
  { name: "ip-sustained", ttl: seconds(60), limit: envInt("THROTTLE_IP_SUSTAINED", 8_000) },
];

export const THROTTLER_TIERS: ThrottlerOptions[] = [...USER_TIERS, ...IP_TIERS];

const isIpTier = (name?: string) => name?.startsWith("ip-") ?? false;

/**
 * Pass 1 — by IP, registered BEFORE SessionGuard so an unauthenticated flood is
 * shed without costing a session lookup.
 */
@Injectable()
export class IpThrottlerGuard extends ThrottlerGuard {
  async onModuleInit(): Promise<void> {
    await super.onModuleInit();
    this.throttlers = this.throttlers.filter((t) => isIpTier(t.name));
  }

  protected getTracker(req: Record<string, unknown>): Promise<string> {
    // Trustworthy only because main.ts sets `trust proxy`; without it every
    // request would carry Traefik's address and share one bucket.
    return Promise.resolve(`ip:${typeof req.ip === "string" ? req.ip : "unknown"}`);
  }

  protected getErrorMessage(): Promise<string> {
    return Promise.resolve("Trop de requêtes. Réessaie dans un instant.");
  }
}

/**
 * Pass 2 — by authenticated user, registered AFTER SessionGuard.
 *
 * Skips unauthenticated requests entirely: they carry no user to key on, and
 * falling back to IP here would re-impose a per-campus limit on public routes.
 * IpThrottlerGuard has already bounded them.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  async onModuleInit(): Promise<void> {
    await super.onModuleInit();
    this.throttlers = this.throttlers.filter((t) => !isIpTier(t.name));
  }

  protected async shouldSkip(context: ExecutionContext): Promise<boolean> {
    if (await super.shouldSkip(context)) return true;
    const req = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>();
    return !req.user;
  }

  protected getTracker(req: Record<string, unknown>): Promise<string> {
    const user = req.user as AuthenticatedUser | undefined;
    return Promise.resolve(user?.sub ? `user:${user.sub}` : "user:anonymous");
  }

  protected getErrorMessage(): Promise<string> {
    return Promise.resolve("Trop de requêtes. Réessaie dans un instant.");
  }
}

/**
 * Report / export generation: renders a PDF or builds a spreadsheet in-process,
 * so it is the most CPU-expensive thing an authenticated user can trigger.
 */
export const ThrottleExpensive = () =>
  Throttle({ burst: { limit: 5, ttl: seconds(10) }, sustained: { limit: 15, ttl: seconds(60) } });

/** File uploads: each one buffers up to 5 MB in memory before it is written. */
export const ThrottleUpload = () =>
  Throttle({ burst: { limit: 10, ttl: seconds(10) }, sustained: { limit: 30, ttl: seconds(60) } });

/** Fan-out sends (push + a notification row per recipient) reach the whole school. */
export const ThrottleBroadcast = () =>
  Throttle({ burst: { limit: 2, ttl: seconds(10) }, sustained: { limit: 10, ttl: seconds(60) } });

/**
 * Directory lookups that return other people's details — the student typeahead.
 *
 * The default user tier (300/min) is a scrape budget, not a typeahead budget: at
 * 8 rows a call it is ~2400 student summaries a minute, and the route is open to
 * A&C service accounts shared across a club bureau. A human filling one combobox
 * issues a handful of calls; 30/min is generous for that and useless for
 * enumeration.
 *
 * The 30/60s ceiling is the anti-scrape control and does not move. The 10s burst
 * does: at 5 it was pure UX friction for the cotisation stand, where one operator
 * types a surname, backspaces, and picks — the debounce collapses that to a few
 * calls but they land together. 10 in 10 seconds still cannot outrun 30 a minute,
 * so raising it buys nothing for an enumerator.
 */
export const ThrottleDirectory = () =>
  Throttle({ burst: { limit: 10, ttl: seconds(10) }, sustained: { limit: 30, ttl: seconds(60) } });

/**
 * Exempt a route from rate limiting entirely.
 *
 * Use this and NOT a bare `@SkipThrottle()`: that decorator defaults to
 * `{ default: true }`, which registers an exemption for a tier literally named
 * "default". None of the tiers above is called that, so the bare form silently
 * exempts nothing — the route stays limited and the bug only shows up under
 * load. Deriving the names from THROTTLER_TIERS also means renaming a tier
 * can't quietly re-limit these routes.
 *
 * Reserved for cheap static assets served straight off disk — map tiles and
 * cover images, where one screen legitimately issues dozens of requests. Volume
 * abuse of those belongs to the reverse proxy, not the application.
 */
export const SkipRateLimit = () =>
  SkipThrottle(
    Object.fromEntries((THROTTLER_TIERS as { name: string }[]).map((tier) => [tier.name, true])),
  );
