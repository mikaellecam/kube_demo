import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { derivesRoleAccount } from "./types";

/**
 * A position account is a login handed to whoever holds a role next: `bdi@`
 * each mandate, an `a&c-account` at every bureau handover. It may authenticate
 * and hold grants but may never be attached to a `students` row, or the next
 * holder inherits the previous one's card, cotisation and profile.
 *
 * Migration 0068 flagged these rows once. `derivesRoleAccount` is that same
 * rule made continuous, applied by the SessionGuard on every request.
 */
describe("derivesRoleAccount", () => {
  it("flags a login carrying the a&c-account group", () => {
    expect(derivesRoleAccount(["a&c-account"], null)).toBe(true);
  });

  it("flags a login bound to an organisation, whatever its groups", () => {
    expect(derivesRoleAccount([], "2e69758f-6ae8-4eaf-9a89-c6959248510e")).toBe(true);
  });

  it("leaves a real person alone", () => {
    expect(derivesRoleAccount(["bdi", "students"], null)).toBe(false);
    expect(derivesRoleAccount(["bde"], null)).toBe(false);
    expect(derivesRoleAccount(["students"], null)).toBe(false);
    expect(derivesRoleAccount([], null)).toBe(false);
  });

  /**
   * The group name is compared exactly, like `resolveAuthGroup`. A near miss
   * must not quietly resolve to "person" AND to a recognised group — it does
   * neither, so the account 403s rather than becoming linkable.
   */
  it("does not accept a near-miss group name", () => {
    expect(derivesRoleAccount(["a&c-Account"], null)).toBe(false);
    expect(derivesRoleAccount(["ac-account"], null)).toBe(false);
  });

  /**
   * The email domain is deliberately not a signal. `@ac.bde-insa-hdf.com` is a
   * hand-typed convention enforced by nothing, so deriving from it would let a
   * typo produce a linkable position account.
   */
  it("ignores the address entirely", () => {
    expect(derivesRoleAccount([], null)).toBe(false);
    expect(derivesRoleAccount(["students"], null)).toBe(false);
  });
});

describe("role-account wiring", () => {
  const guard = readFileSync(join(__dirname, "guards", "session.guard.ts"), "utf8");

  /**
   * Sticky. `groups` and `orgId` are rewritten from the OIDC claim at every
   * sign-in, so a recompute that could also clear the flag would turn a shared
   * bureau login back into a linkable one the moment a property mapping broke.
   */
  it("only ever writes the flag true", () => {
    expect(guard).toContain("isRoleAccount: true");
    expect(guard).not.toContain("isRoleAccount: false }).where");
  });

  it("persists the derivation so readers outside the guard see it", () => {
    // students.service.ts reads the column directly when a BDI links a login to
    // a student, so a guard-local derivation would miss the path that matters.
    expect(guard).toMatch(/update\(userTable\)[\s\S]{0,120}isRoleAccount: true/);
  });
});
