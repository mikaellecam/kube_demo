import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isValidTileCoord } from "@modules/carte/controllers/tiles.controller";

/**
 * Environment-dependent defaults, and the two library behaviours that are
 * invisible from this repo.
 *
 * Both classes of bug here shared a shape: the safe branch depended on a value
 * being *present*, so a missing or blank value selected the permissive one. These
 * pin the direction each default leans, because nothing at runtime will tell you
 * it leaned the wrong way.
 */

const SRC = join(__dirname, "../..");
const main = readFileSync(join(SRC, "main.ts"), "utf8");
const betterAuth = readFileSync(join(SRC, "common/auth/better-auth.ts"), "utf8");
const mail = readFileSync(join(SRC, "common/mail/mail.service.ts"), "utf8");
const schoolDomains = readFileSync(join(SRC, "common/mail/school-domains.ts"), "utf8");

describe("NODE_ENV fails safe", () => {
  /**
   * `envOr` treats blank as unset, and `.env.example` ships `NODE_ENV=` blank
   * with instructions to copy it to deployed environments — so a compose
   * env_file line `NODE_ENV=` overrode the image's own ENV and selected the
   * development branch of five separate checks.
   */
  it("defaults to production, not development", () => {
    expect(main).toContain('envOr("NODE_ENV", "production")');
    expect(main).not.toContain('envOr("NODE_ENV", "development")');
  });

  it("refuses to start on an unrecognised value", () => {
    expect(main).toContain("NODE_ENVS");
    expect(main).toMatch(/throw new Error\(\s*`NODE_ENV must be one of/);
  });
});

describe("Swagger is never published in production", () => {
  /**
   * The OpenAPI document describes every route, DTO field and grant across all
   * 78 controllers — the enumeration step an attacker would otherwise decompile
   * the app for.
   */
  it("gates on an explicit production floor, not merely on a dev value", () => {
    const line = main.slice(main.indexOf("const swaggerEnabled"));
    expect(line).toContain('nodeEnv !== "production"');
  });

  it("allows a non-production opt-in without weakening that floor", () => {
    const line = main.slice(main.indexOf("const swaggerEnabled"));
    expect(line).toContain('envOptional("ENABLE_SWAGGER")');
  });
});

describe("better-auth sign-in rate limit", () => {
  /**
   * better-auth's getDefaultSpecialRules() matches any path starting "/sign-in"
   * and overwrites the configured window/max with { window: 10, max: 3 }, before
   * customRules are consulted. The limiter keys on (ip, path) and campus NAT puts
   * the whole school on one address, so the default is a campus-wide sign-in wall
   * — 3 attempts per 10 seconds for ~1500 students.
   *
   * customRules is the only thing in this repo that can beat that default, so its
   * absence is silent and total. /api/auth/* is terminal middleware ahead of the
   * Nest router, so neither app throttler covers these routes.
   */
  it("overrides the library's /sign-in special rule explicitly", () => {
    expect(betterAuth).toContain("customRules");
    expect(betterAuth).toMatch(/"\/sign-in\/oauth2":\s*\{\s*window:\s*60,\s*max:\s*\d+/);
  });

  it("covers the OAuth callback and session check, which carry the student's own IP", () => {
    expect(betterAuth).toContain('"/oauth2/callback/*"');
    expect(betterAuth).toContain('"/get-session"');
  });

  it("sizes the sign-in allowance for a shared NAT address, not one person", () => {
    const rule = /"\/sign-in\/oauth2":\s*\{\s*window:\s*60,\s*max:\s*(\d+)/.exec(betterAuth);
    expect(rule).not.toBeNull();
    expect(Number(rule?.[1])).toBeGreaterThanOrEqual(100);
  });
});

describe("group inference can never confer privilege", () => {
  /**
   * `mapProfileToUser` runs with `overrideUserInfo: true`, so this is
   * re-evaluated at EVERY sign-in, not just the first — and Authentik's default
   * user-settings flow lets a user edit their own email. Inferring `bde` from an
   * email domain therefore let anyone reaching a no-group-claim state choose to
   * be resolved as BDE_STAFF.
   */
  it("never infers a privileged group from an email domain", () => {
    const fn = betterAuth.slice(
      betterAuth.indexOf("function inferGroupsFromEmail"),
      betterAuth.indexOf("function resolveMobileSchemes"),
    );
    expect(fn).not.toContain('"bde"');
    expect(fn).not.toContain("bde-insa-hdf.com");
  });

  it("still allows the unprivileged student fallback", () => {
    const fn = betterAuth.slice(
      betterAuth.indexOf("function inferGroupsFromEmail"),
      betterAuth.indexOf("function resolveMobileSchemes"),
    );
    expect(fn).toContain('"students"');
  });
});

describe("tile coordinates are clamped before reaching pmtiles", () => {
  it("accepts a real tile", () => {
    expect(isValidTileCoord(0, 0, 0)).toBe(true);
    expect(isValidTileCoord(14, 8000, 5000)).toBe(true);
  });

  /** pmtiles throws "exceeds max safe number limit" above 26. */
  it("rejects a zoom past the pmtiles ceiling", () => {
    expect(isValidTileCoord(27, 0, 0)).toBe(false);
    expect(isValidTileCoord(99, 0, 0)).toBe(false);
  });

  /** ParseIntPipe accepts negatives; `1 << -1` wraps and the bounds go negative. */
  it("rejects negative coordinates", () => {
    expect(isValidTileCoord(-1, 0, 0)).toBe(false);
    expect(isValidTileCoord(5, -1, 0)).toBe(false);
    expect(isValidTileCoord(5, 0, -1)).toBe(false);
  });

  it("rejects coordinates outside the 2^z grid", () => {
    expect(isValidTileCoord(0, 1, 0)).toBe(false);
    expect(isValidTileCoord(2, 4, 0)).toBe(false);
    expect(isValidTileCoord(2, 0, 4)).toBe(false);
  });

  it("rejects non-integers", () => {
    expect(isValidTileCoord(1.5, 0, 0)).toBe(false);
    expect(isValidTileCoord(Number.NaN, 0, 0)).toBe(false);
  });
});

describe("signalement inbox is group-gated", () => {
  /**
   * GroupsGuard fails open on missing metadata, so @RequireGrant alone left this
   * reachable by any non-student group holding the `application` grant — which
   * the feed requires A&C service accounts to hold.
   */
  const controller = readFileSync(
    join(SRC, "modules/application/signalement/controllers/signalement.controller.ts"),
    "utf8",
  );

  it("declares an explicit group gate at class level", () => {
    expect(controller).toMatch(/@AllowGroups\(AuthGroup\.BDI,\s*AuthGroup\.BDE_STAFF\)/);
  });

  it("does not admit A&C service accounts", () => {
    expect(controller).not.toContain("AC_ACCOUNT");
  });
});

/**
 * Outbound mail, which is the newest env-dependent default and the one whose
 * wrong lean costs money rather than availability.
 */
describe("mail fails safe when unconfigured", () => {
  /**
   * Local development has no SMTP credentials. If MailService threw from its
   * constructor the way CryptoService does for FIELD_ENCRYPTION_KEY, the whole
   * API would stop booting for every developer the day this shipped.
   */
  it("disables sending rather than refusing to boot", () => {
    expect(mail).toContain("this.transporter = null");
    expect(mail).not.toMatch(/constructor\(\)[\s\S]{0,400}throw new Error/);
  });

  /** Blank must count as unset, or `SMTP_HOST=` configures a host of "". */
  it("reads its config through envOptional, never process.env directly", () => {
    expect(mail).toContain('envOptional("SMTP_HOST")');
    expect(mail).not.toMatch(/process\.env\.SMTP_/);
  });

  /**
   * The domain list leans the other way on purpose: an empty list would mean
   * "no address is ever a school address", which silently disables verification
   * for everybody instead of failing.
   */
  it("falls back to a real domain list rather than an empty one", () => {
    expect(schoolDomains).toContain('envList("SCHOOL_EMAIL_DOMAINS", DEFAULT_DOMAINS)');
    expect(schoolDomains).toContain('const DEFAULT_DOMAINS = ["insa-hdf.fr"]');
  });

  /**
   * Exact domain match, never a suffix test. `endsWith("insa-hdf.fr")` accepts
   * `evil-insa-hdf.fr`, a domain anyone can register, and a false positive here
   * puts an unproven address into a matching key.
   */
  it("matches domains exactly", () => {
    // Comments stripped: the file EXPLAINS the endsWith trap in prose, and the
    // assertion is about the code, not the explanation.
    const code = schoolDomains.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).toContain("schoolEmailDomains().includes(domain)");
    expect(code).not.toMatch(/endsWith\(/);
  });
});
