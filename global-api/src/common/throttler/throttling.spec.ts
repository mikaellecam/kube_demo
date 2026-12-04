import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { IpThrottlerGuard, SkipRateLimit, THROTTLER_TIERS, UserThrottlerGuard } from "./throttling";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";

const SRC = join(__dirname, "../..");

/** Reach the protected tracker without standing up the whole Nest module. */
type Trackable = { getTracker(req: Record<string, unknown>): Promise<string> };
function tracker(): Trackable {
  return Object.create(UserThrottlerGuard.prototype) as Trackable;
}
function ipTracker(): Trackable {
  return Object.create(IpThrottlerGuard.prototype) as Trackable;
}

function user(sub: string): AuthenticatedUser {
  return {
    sub,
    email: `${sub}@insa-hdf.fr`,
    name: sub,
    groups: ["students"],
    group: AuthGroup.STUDENTS,
    fullAccess: false,
    orgId: null,
    isRoleAccount: false,
    grants: [],
    impersonator: null,
  };
}

describe("UserThrottlerGuard tracker", () => {
  it("keys authenticated requests by user, not IP", async () => {
    await expect(tracker().getTracker({ user: user("u1"), ip: "10.0.0.1" })).resolves.toBe(
      "user:u1",
    );
  });

  /**
   * The reason this guard exists. Every student is behind campus NAT, so an
   * IP-keyed limit would let one abuser exhaust the budget for the whole
   * school. Two users on ONE address must get independent buckets.
   */
  it("gives two users behind the same NAT address separate buckets", async () => {
    const t = tracker();
    const a = await t.getTracker({ user: user("alice"), ip: "193.48.1.1" });
    const b = await t.getTracker({ user: user("bob"), ip: "193.48.1.1" });
    expect(a).not.toBe(b);
  });

  it("never collides a user id with an IP of the same text", async () => {
    const asUser = await tracker().getTracker({ user: user("203.0.113.7") });
    const asIp = await ipTracker().getTracker({ ip: "203.0.113.7" });
    expect(asUser).not.toBe(asIp);
  });
});

describe("IpThrottlerGuard tracker", () => {
  it("keys by IP, and ignores any user present", async () => {
    await expect(ipTracker().getTracker({ ip: "203.0.113.7", user: user("u1") })).resolves.toBe(
      "ip:203.0.113.7",
    );
  });

  it("degrades to a constant rather than throwing when the IP is absent", async () => {
    await expect(ipTracker().getTracker({})).resolves.toBe("ip:unknown");
  });
});

describe("throttler configuration", () => {
  const tiers = THROTTLER_TIERS as { name: string; limit: number; ttl: number }[];

  it("defines a user pass and an IP pass", () => {
    expect(tiers.map((t) => t.name)).toEqual(["burst", "sustained", "ip-burst", "ip-sustained"]);
  });

  it("keeps each burst allowance below its sustained counterpart", () => {
    const by = (n: string) => tiers.find((t) => t.name === n)!;
    expect(by("burst").limit).toBeLessThan(by("sustained").limit);
    expect(by("ip-burst").limit).toBeLessThan(by("ip-sustained").limit);
  });

  // The IP pass caps a whole NAT'd campus, so it must sit well above the
  // per-user pass or it becomes the effective limit for everyone.
  it("makes the IP allowance far looser than the per-user one", () => {
    const by = (n: string) => tiers.find((t) => t.name === n)!;
    expect(by("ip-sustained").limit).toBeGreaterThan(by("sustained").limit * 5);
  });
});

describe("SkipRateLimit", () => {
  /**
   * The trap this helper exists for: a bare `@SkipThrottle()` writes metadata
   * for a tier named "default", which none of ours is, so it exempts nothing
   * and the route stays limited — visible only under load.
   */
  it("exempts every configured tier by name", () => {
    class Target {}
    SkipRateLimit()(Target);
    const names = (THROTTLER_TIERS as { name: string }[]).map((t) => t.name);
    for (const name of names) {
      expect(Reflect.getMetadata(`THROTTLER:SKIP${name}`, Target)).toBe(true);
    }
    expect(Reflect.getMetadata("THROTTLER:SKIPdefault", Target)).toBeUndefined();
  });
});

/**
 * Source-level guards. Rate limiting is only meaningful if `req.ip` is real and
 * if the auth routes — which bypass the Nest guard chain entirely — carry their
 * own limiter, so both are pinned here.
 */
describe("rate-limiting prerequisites", () => {
  const main = readFileSync(join(SRC, "main.ts"), "utf8");
  const betterAuth = readFileSync(join(SRC, "common/auth/better-auth.ts"), "utf8");

  it("sets trust proxy so req.ip is the client, not Traefik", () => {
    expect(main).toContain('expressApp.set("trust proxy"');
  });

  it("never trusts the entire proxy chain (which would restore IP spoofing)", () => {
    expect(main).not.toMatch(/set\("trust proxy",\s*true\)/);
  });

  it("rate limits better-auth, which the Nest throttler cannot reach", () => {
    expect(betterAuth).toMatch(/rateLimit:\s*\{[^}]*enabled:\s*true/s);
  });

  it("reads the client IP from a proxy-set header, not the spoofable XFF default", () => {
    expect(betterAuth).toContain("ipAddressHeaders");
    // envOr, not `??`: AUTH_IP_HEADER= in a .env file yields "", which `??`
    // passes through — better-auth then called headers.get("") and crashed.
    expect(betterAuth).toMatch(/envOr\("AUTH_IP_HEADER", "x-real-ip"\)/);
  });

  // A bare @SkipThrottle() is a silent no-op against named tiers.
  it("uses SkipRateLimit, never a bare @SkipThrottle, in controllers", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (
          entry.name.endsWith(".controller.ts") &&
          readFileSync(full, "utf8").includes("@SkipThrottle()")
        ) {
          offenders.push(entry.name);
        }
      }
    };
    walk(SRC);
    expect(offenders).toEqual([]);
  });
});
