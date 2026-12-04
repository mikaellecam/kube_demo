import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const AUTH_DIR = __dirname;

/**
 * Offboarding invariants.
 *
 * The audit's finding was that nothing revoked access: groups are read once at
 * sign-in and better-auth slides a session's expiry forward on activity, so a
 * departing member kept working access indefinitely. These pin the properties
 * that fix relies on, so a refactor can't quietly undo them.
 */
describe("account disable / session revocation", () => {
  const guard = readFileSync(join(AUTH_DIR, "guards/session.guard.ts"), "utf8");
  const controller = readFileSync(join(AUTH_DIR, "admin-users.controller.ts"), "utf8");
  const schema = readFileSync(join(AUTH_DIR, "entities/user.schema.ts"), "utf8");

  it("stores the kill switch on the user row", () => {
    expect(schema).toContain('disabledAt: timestamp("disabledAt"');
  });

  it("checks disabled state in the SessionGuard", () => {
    expect(guard).toMatch(/await this\.loadAccountFlags\(rawUser\.id\)/);
    expect(guard).toMatch(/if \(accountFlags\.disabled\)/);
    expect(guard).toContain("ACCOUNT_DISABLED");
  });

  /**
   * The check must hit the database, not the better-auth payload: in production
   * the session is cookie-cached for 5 minutes, so a payload-based check would
   * leave an offboarded account working for that long.
   */
  it("reads disabled state live from the row, not from the session payload", () => {
    const fn = guard.slice(guard.indexOf("private async loadAccountFlags"));
    expect(fn).toContain("this.db");
    expect(fn).toContain("userTable.disabledAt");
    // Would indicate it was taken off the better-auth payload instead.
    expect(guard).not.toMatch(/rawUser\.disabledAt/);
  });

  it("refuses the request before resolving groups or auto-claiming a student", () => {
    const disabledIdx = guard.indexOf("this.loadAccountFlags(rawUser.id)");
    expect(disabledIdx).toBeGreaterThan(-1);
    expect(disabledIdx).toBeLessThan(guard.indexOf("resolveAuthGroup(groups)"));
    expect(disabledIdx).toBeLessThan(guard.indexOf("this.autoClaimStudent"));
  });

  // Otherwise any BDI could reach a disabled account by impersonating it.
  it("blocks impersonating a disabled account", () => {
    const fn = guard.slice(guard.indexOf("private async resolveImpersonationTarget"));
    expect(fn).toContain("disabledAt: userTable.disabledAt");
    expect(fn).toMatch(/target\.disabledAt != null.*return null/s);
  });

  it("restricts the offboarding controller to BDI", () => {
    expect(controller).toMatch(/@Controller\("admin\/users"\)\s*\n@AllowGroups\(AuthGroup\.BDI\)/);
  });

  it("refuses to let an admin disable their own account", () => {
    expect(controller).toMatch(/id === actor\.sub/);
  });

  it("drops sessions as part of disabling, not only on the separate endpoint", () => {
    const disable = controller.slice(
      controller.indexOf("async disable("),
      controller.indexOf("async enable("),
    );
    expect(disable).toContain("this.dropSessions(id)");
  });

  it("offers a way back — disable must be reversible", () => {
    expect(controller).toContain("async enable(");
    expect(controller).toMatch(/set\(\{ disabledAt: null \}\)/);
  });

  it("audits every offboarding action", () => {
    for (const action of ["async disable(", "async enable(", "async revokeSessions("]) {
      const body = controller.slice(controller.indexOf(action));
      expect(body.slice(0, 1400)).toContain("this.audit.record");
    }
  });
});

describe("migration", () => {
  const root = join(AUTH_DIR, "../../..");

  it("is registered in the drizzle journal, or it will never be applied", () => {
    const journal = JSON.parse(readFileSync(join(root, "drizzle/meta/_journal.json"), "utf8")) as {
      entries: { tag: string }[];
    };
    expect(journal.entries.map((e) => e.tag)).toContain("0066_user_disabled_at");
  });

  it("adds the column idempotently so a re-run cannot fail the deploy", () => {
    const sql = readFileSync(join(root, "drizzle/0066_user_disabled_at.sql"), "utf8");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS");
    // A NOT NULL column would need a backfill and would break existing rows.
    expect(sql).not.toMatch(/disabledAt"?\s+timestamp[^;]*NOT NULL/i);
  });
});
