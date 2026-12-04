import { describe, expect, it } from "vitest";
import { decideEligibility } from "@modules/events/services/registrations.service";
import { ageFromBirthDate } from "./member-card.service";

type EventShape = Parameters<typeof decideEligibility>[0];

const OPEN: EventShape = {
  opensAt: new Date(),
  registrationMode: "OPEN",
  publicationStatus: "NOT_PUBLISHED",
  cotisantsOnly: false,
};
const SHOTGUN_SEALED: EventShape = {
  opensAt: new Date(),
  registrationMode: "SHOTGUN",
  publicationStatus: "NOT_PUBLISHED",
  cotisantsOnly: false,
};
const SHOTGUN_PUBLISHED: EventShape = { ...SHOTGUN_SEALED, publicationStatus: "PUBLISHED" };
const INFORMATIONAL: EventShape = { ...OPEN, opensAt: null };

describe("decideEligibility (member-card door verdict)", () => {
  it("informational events → NO_REGISTRATION", () => {
    expect(decideEligibility(INFORMATIONAL, [], false).verdict).toBe("NO_REGISTRATION");
  });

  it("OPEN + an active registration → ALLOWED", () => {
    expect(decideEligibility(OPEN, [{ status: "REGISTERED" }], false).verdict).toBe("ALLOWED");
  });

  it("no registration → NOT_REGISTERED; only a CANCELLED row → CANCELLED", () => {
    expect(decideEligibility(OPEN, [], false).verdict).toBe("NOT_REGISTERED");
    expect(decideEligibility(OPEN, [{ status: "CANCELLED" }], false).verdict).toBe("CANCELLED");
  });

  it("SHOTGUN before publish → RESULTS_NOT_PUBLISHED (never leaks the sealed result)", () => {
    const r = decideEligibility(SHOTGUN_SEALED, [{ status: "REGISTERED" }], false);
    expect(r.verdict).toBe("RESULTS_NOT_PUBLISHED");
    expect(r.resultsPublished).toBe(false);
  });

  it("SHOTGUN after publish maps the sealed status", () => {
    expect(decideEligibility(SHOTGUN_PUBLISHED, [{ status: "CONFIRMED" }], false).verdict).toBe(
      "ALLOWED",
    );
    expect(decideEligibility(SHOTGUN_PUBLISHED, [{ status: "WAITLISTED" }], false).verdict).toBe(
      "WAITLISTED",
    );
    expect(decideEligibility(SHOTGUN_PUBLISHED, [{ status: "REJECTED" }], false).verdict).toBe(
      "REJECTED",
    );
  });

  it("an active row wins over a stale CANCELLED row (re-registration)", () => {
    const r = decideEligibility(OPEN, [{ status: "CANCELLED" }, { status: "REGISTERED" }], false);
    expect(r.verdict).toBe("ALLOWED");
  });

  it("cotisantsOnly is info-only: the registration verdict still wins", () => {
    const r = decideEligibility(
      { ...OPEN, cotisantsOnly: true },
      [{ status: "REGISTERED" }],
      false,
    );
    expect(r.verdict).toBe("ALLOWED");
    expect(r.cotisantsOnlyUnmet).toBe(true);
  });
});

describe("ageFromBirthDate", () => {
  it("returns null for missing/implausible dates", () => {
    expect(ageFromBirthDate(null)).toBeNull();
    expect(ageFromBirthDate("not-a-date")).toBeNull();
  });

  it("computes exact age on a birthday today", () => {
    const now = new Date();
    const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(now.getUTCDate()).padStart(2, "0");
    // Born 25 years ago on today's date → exactly 25 (birthday reached).
    expect(ageFromBirthDate(`${now.getUTCFullYear() - 25}-${mm}-${dd}`)).toBe(25);
  });

  it("computes age against a fixed early-year birthday", () => {
    // 1 Jan has always passed within the current year → currentYear - birthYear.
    expect(ageFromBirthDate("2000-01-01")).toBe(new Date().getUTCFullYear() - 2000);
  });
});
