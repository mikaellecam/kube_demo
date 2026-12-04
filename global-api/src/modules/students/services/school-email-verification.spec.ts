import { describe, expect, it } from "vitest";
import {
  DEFAULT_DAILY_CAP,
  exceededSendLimit,
  type SendCounts,
} from "./school-email-verification.service";

const NONE: SendCounts = {
  studentHour: 0,
  studentDay: 0,
  targetHour: 0,
  targetDay: 0,
  globalDay: 0,
};

describe("exceededSendLimit", () => {
  it("allows a first request", () => {
    expect(exceededSendLimit(NONE, DEFAULT_DAILY_CAP)).toBeNull();
  });

  it("allows a resend while under every window", () => {
    expect(
      exceededSendLimit(
        { ...NONE, studentHour: 2, studentDay: 2, globalDay: 40 },
        DEFAULT_DAILY_CAP,
      ),
    ).toBeNull();
  });

  it("refuses on the per-student hourly window", () => {
    expect(exceededSendLimit({ ...NONE, studentHour: 3 }, DEFAULT_DAILY_CAP)).toMatchObject({
      code: "VERIFICATION_RATE_LIMITED",
    });
  });

  it("refuses on the per-student daily window even when the hour is clear", () => {
    // Someone spacing requests out an hour apart still hits a ceiling; without
    // the daily window they could send all day at exactly the hourly rate.
    expect(exceededSendLimit({ ...NONE, studentDay: 10 }, DEFAULT_DAILY_CAP)).toMatchObject({
      code: "VERIFICATION_RATE_LIMITED",
    });
  });

  it("refuses on the per-target window, so many accounts cannot flood one mailbox", () => {
    expect(exceededSendLimit({ ...NONE, targetHour: 3 }, DEFAULT_DAILY_CAP)).toMatchObject({
      code: "VERIFICATION_RATE_LIMITED",
    });
    expect(exceededSendLimit({ ...NONE, targetDay: 10 }, DEFAULT_DAILY_CAP)).toMatchObject({
      code: "VERIFICATION_RATE_LIMITED",
    });
  });

  it("gives the per-target refusal the SAME body as the per-student one", () => {
    // Distinguishing them would tell a caller that somebody ELSE is asking
    // about that mailbox, which is a fact about a third party.
    const mine = exceededSendLimit({ ...NONE, studentHour: 3 }, DEFAULT_DAILY_CAP);
    const theirs = exceededSendLimit({ ...NONE, targetHour: 3 }, DEFAULT_DAILY_CAP);
    expect(theirs).toEqual(mine);
  });

  it("trips the global cap even when every per-key window is clear", () => {
    // The case the per-key windows cannot see: hundreds of accounts each
    // politely under their own limit, adding up to a bill nobody approved.
    expect(
      exceededSendLimit({ ...NONE, globalDay: DEFAULT_DAILY_CAP }, DEFAULT_DAILY_CAP),
    ).toMatchObject({ code: "VERIFICATION_UNAVAILABLE" });
  });

  it("allows the very last send under the cap (the boundary is >=, not >)", () => {
    expect(
      exceededSendLimit({ ...NONE, globalDay: DEFAULT_DAILY_CAP - 1 }, DEFAULT_DAILY_CAP),
    ).toBeNull();
  });

  it("honours a lowered cap", () => {
    expect(exceededSendLimit({ ...NONE, globalDay: 5 }, 5)).toMatchObject({
      code: "VERIFICATION_UNAVAILABLE",
    });
  });

  it("reports the per-key refusal first when both apply", () => {
    // The per-key message tells the caller to wait an hour, which is true and
    // actionable. The global one tells them to come back tomorrow, which would
    // be misleading for somebody who is simply spamming the button.
    expect(
      exceededSendLimit({ ...NONE, studentHour: 9, globalDay: 9999 }, DEFAULT_DAILY_CAP),
    ).toMatchObject({ code: "VERIFICATION_RATE_LIMITED" });
  });
});
