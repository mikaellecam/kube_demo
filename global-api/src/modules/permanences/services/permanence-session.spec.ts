import { describe, expect, it } from "vitest";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import {
  AUTO_CLOSE_AFTER_MS,
  canReopenPermanenceSession,
  isStale,
  staleAt,
} from "./permanence-session";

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

const OPENED = new Date("2026-10-14T12:00:00.000Z");
const LAST_PAYMENT = new Date("2026-10-14T13:30:00.000Z");

describe("staleAt", () => {
  /**
   * Measured from the last payment, not from `openedAt`, or a busy three-hour
   * shift would close itself an hour in while people are still queueing.
   */
  it("counts from the last payment when there is one", () => {
    expect(staleAt({ openedAt: OPENED, lastPaymentAt: LAST_PAYMENT })).toEqual(
      new Date(LAST_PAYMENT.getTime() + AUTO_CLOSE_AFTER_MS),
    );
  });

  /** A session opened by a misclick still has to clear itself out of the queue. */
  it("falls back to openedAt for a session that took no payment", () => {
    expect(staleAt({ openedAt: OPENED, lastPaymentAt: null })).toEqual(
      new Date(OPENED.getTime() + AUTO_CLOSE_AFTER_MS),
    );
  });
});

describe("isStale", () => {
  const session = { openedAt: OPENED, lastPaymentAt: LAST_PAYMENT };
  const boundary = staleAt(session);

  it("is false before the window elapses", () => {
    expect(isStale(new Date(boundary.getTime() - 1), session)).toBe(false);
  });

  /**
   * Strictly after. At the boundary instant the session is still open, so a
   * payment landing exactly on it extends the shift rather than starting a
   * second session for the same crew.
   */
  it("is false exactly at the boundary", () => {
    expect(isStale(boundary, session)).toBe(false);
  });

  it("is true once past it", () => {
    expect(isStale(new Date(boundary.getTime() + 1), session)).toBe(true);
  });
});

describe("canReopenPermanenceSession", () => {
  describe("not yet imported: nothing has reached compta, the stand fixes its own typos", () => {
    it.each([
      ["plain BDE staff", STAFF],
      ["the bureau tier", BUREAU],
      ["BDI", BDI],
    ])("lets %s reopen", (_label, actor) => {
      expect(canReopenPermanenceSession(actor, false)).toBe(true);
    });
  });

  describe("imported: reopening unwinds ledger lines and a caisse movement", () => {
    it("refuses plain BDE staff", () => {
      expect(canReopenPermanenceSession(STAFF, true)).toBe(false);
    });

    it.each([
      ["the bureau tier", BUREAU],
      ["BDI", BDI],
      // Named in the refusal message, so it has to actually work. The
      // treasurer's authority is the grant, not the bureau flag.
      ["a treasury WRITE holder", TREASURER],
    ])("allows %s", (_label, actor) => {
      expect(canReopenPermanenceSession(actor, true)).toBe(true);
    });

    it("refuses treasury READ: reading the accounts is not correcting them", () => {
      expect(canReopenPermanenceSession(TREASURY_READER, true)).toBe(false);
    });
  });

  it("refuses an unauthenticated caller outright", () => {
    expect(canReopenPermanenceSession(null, false)).toBe(false);
  });

  /**
   * An A&C never reaches this function (the controller's class-level
   * @AllowGroups keeps the stand to BDI + BDE staff), but their GrantGuard
   * bypass is guard-level only, so the predicate must not hand them anything if
   * it ever is reached.
   */
  it("refuses an A&C service account on an imported session", () => {
    const ac = user({ group: AuthGroup.AC_ACCOUNT, orgId: "org-1", isRoleAccount: true });
    expect(canReopenPermanenceSession(ac, true)).toBe(false);
  });
});
