import { describe, expect, it } from "vitest";
import { AuthGroup } from "./types";
import { identityKindFor, needsOnboarding } from "./onboarding";

const ONBOARDED = { onboardedAt: new Date("2026-09-01T10:00:00Z") };
const NOT_ONBOARDED = { onboardedAt: null };

function login(group: AuthGroup, isRoleAccount = false) {
  return { group, isRoleAccount };
}

describe("identityKindFor", () => {
  it("records a student login as STUDENT", () => {
    expect(identityKindFor(AuthGroup.STUDENTS)).toBe("STUDENT");
  });

  // A BDE login is STAFF even when it is the person's only identity.
  it.each([AuthGroup.BDE_STAFF, AuthGroup.BDI, AuthGroup.AC_ACCOUNT])(
    "records %s as STAFF",
    (group) => {
      expect(identityKindFor(group)).toBe("STAFF");
    },
  );
});

describe("needsOnboarding", () => {
  // The half that must not change: a student login behaves exactly as it did
  // under the old `group === STUDENTS && !onboardedAt`.
  it("is true for a student who has not finished", () => {
    expect(needsOnboarding(login(AuthGroup.STUDENTS), NOT_ONBOARDED)).toBe(true);
  });

  it("is false for a student who has", () => {
    expect(needsOnboarding(login(AuthGroup.STUDENTS), ONBOARDED)).toBe(false);
  });

  // The half that changed. This used to be permanently false, which is why a
  // BDE account could reach the mobile app with no filiere and never be asked.
  it("is true for BDE staff who have not finished", () => {
    expect(needsOnboarding(login(AuthGroup.BDE_STAFF), NOT_ONBOARDED)).toBe(true);
  });

  it("is false for BDE staff who have", () => {
    expect(needsOnboarding(login(AuthGroup.BDE_STAFF), ONBOARDED)).toBe(false);
  });

  it("is true for a BDI who is a person and has not finished", () => {
    expect(needsOnboarding(login(AuthGroup.BDI), NOT_ONBOARDED)).toBe(true);
  });

  // No fiche at all is the state a brand new bureau member is in before their
  // first sign-in completes. It must read as "not finished", not as "finished".
  it("is true when there is no fiche yet", () => {
    expect(needsOnboarding(login(AuthGroup.BDE_STAFF), null)).toBe(true);
    expect(needsOnboarding(login(AuthGroup.BDE_STAFF), undefined)).toBe(true);
  });

  // Positions are excluded, or they are trapped on a form the API refuses to
  // let them submit (ROLE_ACCOUNT_NOT_LINKABLE).
  it("is false for a role account regardless of group or fiche", () => {
    expect(needsOnboarding(login(AuthGroup.BDI, true), NOT_ONBOARDED)).toBe(false);
    expect(needsOnboarding(login(AuthGroup.BDE_STAFF, true), null)).toBe(false);
  });

  it("is false for an A&C service account even if the flag has not been set yet", () => {
    expect(needsOnboarding(login(AuthGroup.AC_ACCOUNT), NOT_ONBOARDED)).toBe(false);
  });
});
