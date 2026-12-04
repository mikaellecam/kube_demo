import { describe, expect, it } from "vitest";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { canUnwindCotisation } from "./cotisation-unwind";

function user(over: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    sub: "u1",
    email: "u1@bde-insa-hdf.com",
    name: "Test",
    groups: [],
    group: AuthGroup.BDE_STAFF,
    orgId: null,
    isRoleAccount: false,
    fullAccess: false,
    grants: [],
    ...over,
  } as AuthenticatedUser;
}

const STAFF = user();
const BUREAU = user({ fullAccess: true });
const BDI = user({ group: AuthGroup.BDI });
const TREASURER = user({ grants: [{ module: "treasury", level: GrantLevel.WRITE }] });
const TREASURY_READER = user({ grants: [{ module: "treasury", level: GrantLevel.READ }] });

describe("canUnwindCotisation", () => {
  describe("open batch: the stand fixes its own typos", () => {
    it.each([
      ["plain BDE staff", STAFF],
      ["the bureau tier", BUREAU],
      ["BDI", BDI],
    ])("lets %s archive", (_label, actor) => {
      expect(canUnwindCotisation(actor, false)).toBe(true);
    });
  });

  describe("settled batch: unwinding posts a compensating expense", () => {
    it("refuses plain BDE staff", () => {
      expect(canUnwindCotisation(STAFF, true)).toBe(false);
    });

    it.each([
      ["the bureau tier", BUREAU],
      ["BDI", BDI],
      // Named in the refusal message, so it has to actually work. The
      // treasurer's authority is the grant, not the bureau flag.
      ["a treasury WRITE holder", TREASURER],
    ])("allows %s", (_label, actor) => {
      expect(canUnwindCotisation(actor, true)).toBe(true);
    });

    it("refuses treasury READ: reading the accounts is not correcting them", () => {
      expect(canUnwindCotisation(TREASURY_READER, true)).toBe(false);
    });
  });

  it("refuses an unauthenticated caller outright", () => {
    expect(canUnwindCotisation(null, false)).toBe(false);
  });

  /**
   * An A&C never reaches this function (the controller's class-level
   * @AllowGroups keeps the register to BDI + BDE staff), but their GrantGuard
   * bypass is guard-level only, so the predicate must not hand them anything if
   * it ever is reached.
   */
  it("refuses an A&C service account on a settled batch", () => {
    const ac = user({ group: AuthGroup.AC_ACCOUNT, orgId: "org-1", isRoleAccount: true });
    expect(canUnwindCotisation(ac, true)).toBe(false);
  });
});
