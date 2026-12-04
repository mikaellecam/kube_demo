import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { generateLinkCode, LINK_CODE_TTL_MINUTES } from "./better-auth";

/**
 * The account-link code.
 *
 * A BDE member holds two Authentik logins and nothing in Authentik connects
 * them. They prove both are theirs by minting a code in the dashboard session
 * and entering it in the app — the only proof available, because this backend
 * cannot send email.
 */
describe("generateLinkCode", () => {
  it("is 8 characters from the unambiguous alphabet", () => {
    for (let i = 0; i < 200; i += 1) {
      expect(generateLinkCode()).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    }
  });

  /**
   * Someone reads this off a screen and types it into a phone. I/O/0/1 are the
   * pairs people get wrong, so they are not in the alphabet at all.
   */
  it("never emits characters that are misread for one another", () => {
    const codes = Array.from({ length: 400 }, () => generateLinkCode()).join("");
    expect(codes).not.toMatch(/[IO01]/);
  });

  it("does not repeat itself", () => {
    const seen = new Set(Array.from({ length: 500 }, () => generateLinkCode()));
    // 32^8 keyspace; a duplicate in 500 draws would mean the generator is broken.
    expect(seen.size).toBe(500);
  });
});

describe("account-link wiring", () => {
  const dir = __dirname;
  const betterAuth = readFileSync(join(dir, "better-auth.ts"), "utf8");
  const me = readFileSync(join(dir, "me.controller.ts"), "utf8");

  it("keeps the code short-lived", () => {
    expect(LINK_CODE_TTL_MINUTES).toBeLessThanOrEqual(10);
    expect(betterAuth).toContain("expiresIn: LINK_CODE_TTL_MINUTES");
  });

  /**
   * /api/auth/* is terminal Express middleware mounted ahead of the Nest router,
   * so the plugin's own routes bypass SessionGuard/GroupsGuard/GrantGuard
   * entirely. The generate route must therefore never be client-reachable — only
   * the guarded /api/me/link-code wrapper may call it.
   */
  it("does not expose the plugin's generate route to clients", () => {
    expect(betterAuth).toContain("disableClientRequest: true");
  });

  /** We want the proof of identity, not to swap the caller into the other session. */
  it("does not let verification hand out the other session", () => {
    expect(betterAuth).toContain("disableSetSessionCookie: true");
  });

  it("stores the code hashed", () => {
    expect(betterAuth).toContain('storeToken: "hashed"');
  });

  it("mints from a staff session and consumes in a student session", () => {
    // Slice from the route decorator, not the method name — the guards sit above it.
    const mint = me.slice(me.indexOf('@Post("link-code")'), me.indexOf('@Post("link-confirm")'));
    expect(mint).toContain("AuthGroup.BDE_STAFF");
    expect(mint).toContain("generateOneTimeToken");

    const confirm = me.slice(me.indexOf('@Post("link-confirm")'));
    expect(confirm).toContain("@AllowStudents()");
    expect(confirm).toContain("verifyOneTimeToken");
  });

  /** A position account is not a person — see the bdi@ retraction in 0068. */
  it("refuses to mint a code for a role account", () => {
    const mint = me.slice(me.indexOf('@Post("link-code")'), me.indexOf('@Post("link-confirm")'));
    expect(mint).toContain("user.isRoleAccount");
    expect(mint).toContain("ROLE_ACCOUNT_NOT_LINKABLE");
  });

  /** A guessable code plus an unbounded retry budget is not a proof of anything. */
  it("throttles both ends", () => {
    const mint = me.slice(me.indexOf('@Post("link-code")'), me.indexOf('@Post("link-confirm")'));
    const confirm = me.slice(me.indexOf('@Post("link-confirm")'), me.indexOf("async confirmLink"));
    expect(mint).toContain("@ThrottleExpensive()");
    expect(confirm).toContain("@ThrottleExpensive()");
  });

  /**
   * A bad code must not tell the caller WHY it failed — expired, never existed,
   * or already used are all the same message, so it cannot be used to probe for
   * live codes.
   */
  it("gives one generic answer for any bad code", () => {
    const confirm = me.slice(me.indexOf("async confirmLink"));
    expect(confirm).toContain("INVALID_LINK_CODE");
  });

  /**
   * Regression: `bdi@` has no student profile by design and is refused if it
   * tries to make one, but the dashboard sends any `@bde-insa-hdf.com` login
   * with no `studentId` to the onboarding form and blocks the rest of the app
   * behind it. Without this flag on the payload the most privileged account in
   * the system is locked out of the dashboard entirely.
   */
  it("tells the client which logins are position accounts", () => {
    const payload = me.slice(me.indexOf("async me("), me.indexOf('@Get("onboarding/filieres")'));
    expect(payload).toContain("isRoleAccount: user.isRoleAccount");
  });

  /**
   * Two rows for one human is a MERGE, not a link. Merging fuses records, so it
   * must not be reachable from a code a student types.
   */
  it("refuses to auto-merge two rows, and says so", () => {
    const confirm = me.slice(me.indexOf("async confirmLink"));
    expect(confirm).toContain("LINK_NEEDS_MERGE");
    expect(confirm).not.toContain("this.students.merge");
  });
});
