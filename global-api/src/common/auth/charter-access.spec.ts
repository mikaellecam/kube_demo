import { describe, expect, it } from "vitest";
import {
  NO_CHARTER_LIMITS,
  addDays,
  computeCharterStatus,
  daysBetween,
  nextValidUntil,
  toIsoDate,
  type CharterFacts,
} from "./charter-access";

/**
 * The clocks the suite runs under. They are settings now, not constants, so the
 * numbers live here: these are the ones the BDE would type for the regime the
 * rule was specified against, and the suite below pins that regime's behaviour.
 * The "clocks off" suite at the end covers the default, where none is set.
 */
const CHARTER_VALIDITY_DAYS = 365;
const CHARTER_GRACE_DAYS = 30;
const CHARTER_ONBOARDING_DAYS = 60;
const LIMITS = {
  validityDays: CHARTER_VALIDITY_DAYS,
  graceDays: CHARTER_GRACE_DAYS,
  onboardingDays: CHARTER_ONBOARDING_DAYS,
};

/** Midday UTC is the same calendar day in Paris all year, so no test straddles a boundary by accident. */
const at = (day: string): Date => new Date(`${day}T12:00:00Z`);

const TEMPLATE_ID = "tpl-1";

/**
 * `templateOrgType` defaults to the org's own type, which is the ordinary case:
 * an organization signs the charter of the kind it is. The cross-series suite
 * below overrides it deliberately, and it is the only place that should.
 */
function facts(over: Partial<CharterFacts> = {}): CharterFacts {
  const orgType = over.orgType ?? "ASSOCIATION";
  return {
    orgType,
    orgCreatedAt: at("2020-01-01"),
    template: { id: TEMPLATE_ID, publishedAt: at("2026-01-01"), resignBy: null },
    activeCharter: {
      templateId: TEMPLATE_ID,
      templateOrgType: orgType,
      validUntil: "2027-06-01",
      validatedAt: at("2026-06-01"),
    },
    // Access long predates every template here, so the runway is decided by the
    // other two anchors. The suite below overrides it on purpose.
    firstAccessAt: at("2020-01-01"),
    hasPendingSubmission: false,
    latestPassationRecordedAt: null,
    extensionUntil: null,
    limits: LIMITS,
    ...over,
  };
}

describe("date helpers", () => {
  it("passes a bare DATE column value through untouched", () => {
    // Round-tripping "2027-06-01" through Date would read it as UTC midnight,
    // which in a timezone behind UTC is the previous day.
    expect(toIsoDate("2027-06-01")).toBe("2027-06-01");
  });

  it("resolves an instant to its Paris day, not its UTC day", () => {
    // 23:30 UTC on 30 June is already 01:30 on 1 July in Paris (UTC+2).
    expect(toIsoDate(new Date("2026-06-30T23:30:00Z"))).toBe("2026-07-01");
  });

  it("crosses a DST transition without losing or gaining a day", () => {
    // Europe/Paris springs forward on 2027-03-28.
    expect(addDays("2027-03-27", 2)).toBe("2027-03-29");
    expect(daysBetween("2027-03-27", "2027-03-29")).toBe(2);
  });

  it("crosses a leap day", () => {
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2);
  });

  it("counts backwards for a past day", () => {
    expect(daysBetween("2027-06-01", "2027-05-01")).toBe(-31);
  });
});

describe("who the charter applies to", () => {
  it("applies to a club on exactly the same terms as an association", () => {
    // Clubs and associations differ only in WHICH template the facts query found
    // for them; every date, window and trigger below is one shared rule.
    const club = computeCharterStatus(facts({ orgType: "CLUB" }), at("2027-06-15"));
    const association = computeCharterStatus(facts({ orgType: "ASSOCIATION" }), at("2027-06-15"));
    expect(club).toEqual(association);
    expect(club.requiresCharter).toBe(true);
  });

  it("blocks a club whose charter lapsed past the grace window", () => {
    const s = computeCharterStatus(facts({ orgType: "CLUB" }), at("2027-07-01"));
    expect(s.state).toBe("BLOCKED");
    expect(s.writeBlocked).toBe(true);
  });

  it("never applies to the BDE umbrella row", () => {
    expect(computeCharterStatus(facts({ orgType: "UMBRELLA" }), at("2030-01-01")).state).toBe(
      "NOT_APPLICABLE",
    );
  });

  it("does not apply while the BDE has published no template", () => {
    // The rollout property: nothing can be late before there is something to sign.
    const s = computeCharterStatus(
      facts({ template: null, activeCharter: null }),
      at("2030-01-01"),
    );
    expect(s.state).toBe("NOT_APPLICABLE");
    expect(s.writeBlocked).toBe(false);
  });

  it("leaves a club alone while only the association charter is published", () => {
    // The per-type rollout property, and the reason publishing one series cannot
    // block the other: the facts query joins the template on `org_type`, so a
    // club with no club template in force arrives here with `template: null`.
    const s = computeCharterStatus(
      facts({ orgType: "CLUB", template: null, activeCharter: null }),
      at("2030-01-01"),
    );
    expect(s.state).toBe("NOT_APPLICABLE");
    expect(s.requiresCharter).toBe(false);
    expect(s.writeBlocked).toBe(false);
  });

  it("treats missing facts as not applicable rather than blocked", () => {
    expect(computeCharterStatus(null).writeBlocked).toBe(false);
  });
});

describe("an organization whose type changed", () => {
  /** A club that formalised into an association, still holding its club charter. */
  const crossSeries = (over: Partial<CharterFacts> = {}) =>
    facts({
      orgType: "ASSOCIATION",
      template: { id: TEMPLATE_ID, publishedAt: at("2026-08-01"), resignBy: null },
      activeCharter: {
        templateId: "club-tpl-1",
        templateOrgType: "CLUB",
        validUntil: "2027-06-01",
        validatedAt: at("2026-06-01"),
      },
      ...over,
    });

  it("does not credit a charter signed against the other series", () => {
    // It has never signed the associations' charter, so it is MISSING and not
    // VALID, whatever date its club charter still carried.
    const s = computeCharterStatus(crossSeries(), at("2026-09-11"));
    expect(s.state).toBe("MISSING");
    expect(s.reason).toBe("ONBOARDING");
  });

  it("gets the onboarding runway of a first-time signatory, not its old terms", () => {
    // It is treated exactly like an organization meeting this charter for the
    // first time: runway from the later of the template's publication and the
    // org's creation, never the club charter's own expiry.
    const s = computeCharterStatus(crossSeries(), at("2026-09-11"));
    expect(s.writeBlocked).toBe(false);
    expect(s.expiresOn).toBe(addDays("2026-08-01", CHARTER_ONBOARDING_DAYS));
    expect(s.reason).toBe("ONBOARDING");
  });

  it("no longer compares two templates that were never alternatives", () => {
    // Trigger 1 asks "is this signature against an older version of the document
    // you are bound by". A club charter is not an older version of the
    // association charter, so a re-sign date on the latter must not be read as a
    // deadline this organization has already missed.
    const s = computeCharterStatus(
      crossSeries({
        template: { id: TEMPLATE_ID, publishedAt: at("2026-08-01"), resignBy: "2026-12-01" },
      }),
      at("2026-09-11"),
    );
    expect(s.reason).not.toBe("TEMPLATE_UPDATED");
    expect(s.writeBlocked).toBe(false);
  });

  /**
   * The residual, pinned so it is a decision rather than a surprise.
   *
   * An organization whose type changes into a series published long ago lands
   * past a runway it was never able to use, because nothing records WHEN it
   * became subject to that charter and `orgCreatedAt` is the date it was created
   * as the other kind. `extend()` is the documented way out, which is what it
   * exists for. Storing a "became subject at" stamp is the real fix, and it
   * belongs with a type-change workflow rather than here.
   */
  it("can land past its runway when the new series was published long ago", () => {
    const s = computeCharterStatus(
      crossSeries({
        template: { id: TEMPLATE_ID, publishedAt: at("2026-01-01"), resignBy: null },
      }),
      at("2026-09-11"),
    );
    expect(s.reason).toBe("ONBOARDING");
    expect(s.writeBlocked).toBe(true);
    // And an extension lifts it, without anybody touching the database by hand.
    expect(
      computeCharterStatus(
        crossSeries({
          template: { id: TEMPLATE_ID, publishedAt: at("2026-01-01"), resignBy: null },
          extensionUntil: "2026-12-01",
        }),
        at("2026-09-11"),
      ).writeBlocked,
    ).toBe(false);
  });

  it("keeps crediting a charter whose series row could not be read", () => {
    // A null org_type is a data repair, not a cross-series signature. Discounting
    // it would silently reset the terms of every organization on the platform if
    // that join ever broke.
    const s = computeCharterStatus(
      crossSeries({
        activeCharter: {
          templateId: TEMPLATE_ID,
          templateOrgType: null,
          validUntil: "2027-06-01",
          validatedAt: at("2026-06-01"),
        },
      }),
      at("2026-09-11"),
    );
    expect(s.state).toBe("VALID");
  });
});

describe("the ordinary lifecycle of a validated charter", () => {
  it("is valid well before expiry", () => {
    const s = computeCharterStatus(facts(), at("2026-09-04"));
    expect(s.state).toBe("VALID");
    expect(s.expiresOn).toBe("2027-06-01");
    expect(s.blocksOn).toBe("2027-07-01");
    expect(s.reason).toBe("NATURAL");
    expect(s.writeBlocked).toBe(false);
  });

  it("warns once inside the renewal window", () => {
    const s = computeCharterStatus(facts(), at("2027-05-01"));
    expect(s.state).toBe("EXPIRING_SOON");
    expect(s.daysUntilExpiry).toBe(31);
    expect(s.writeBlocked).toBe(false);
  });

  it("is still writable on the expiry day itself", () => {
    const s = computeCharterStatus(facts(), at("2027-06-01"));
    expect(s.state).toBe("EXPIRING_SOON");
    expect(s.daysUntilExpiry).toBe(0);
    expect(s.writeBlocked).toBe(false);
  });

  it("enters grace the day after expiry, still writable", () => {
    const s = computeCharterStatus(facts(), at("2027-06-02"));
    expect(s.state).toBe("GRACE");
    expect(s.daysUntilExpiry).toBe(-1);
    expect(s.writeBlocked).toBe(false);
  });

  it("is still writable on the last day of grace", () => {
    const lastGraceDay = addDays("2027-06-01", CHARTER_GRACE_DAYS - 1);
    const s = computeCharterStatus(facts(), at(lastGraceDay));
    expect(s.state).toBe("GRACE");
    expect(s.writeBlocked).toBe(false);
  });

  it("blocks writes on the block day", () => {
    const s = computeCharterStatus(facts(), at("2027-07-01"));
    expect(s.state).toBe("BLOCKED");
    expect(s.writeBlocked).toBe(true);
  });

  it("stays blocked indefinitely afterwards", () => {
    expect(computeCharterStatus(facts(), at("2029-01-01")).writeBlocked).toBe(true);
  });
});

describe("a submission awaiting review suspends the block", () => {
  it("unblocks an org that filed late but before the deadline passed", () => {
    const s = computeCharterStatus(facts({ hasPendingSubmission: true }), at("2027-07-15"));
    expect(s.state).toBe("PENDING");
    expect(s.writeBlocked).toBe(false);
  });

  it("re-blocks once the submission is gone, e.g. rejected", () => {
    expect(computeCharterStatus(facts(), at("2027-07-15")).writeBlocked).toBe(true);
  });
});

describe("an association that has never signed", () => {
  const never = (over: Partial<CharterFacts> = {}) => facts({ activeCharter: null, ...over });

  it("gets a runway from the template's publication, not from its own creation", () => {
    // Org created in 2020, template published 2026-01-01: the runway is the later.
    const s = computeCharterStatus(never(), at("2026-01-15"));
    expect(s.state).toBe("MISSING");
    expect(s.expiresOn).toBe("2026-03-02");
    expect(s.reason).toBe("ONBOARDING");
    expect(s.writeBlocked).toBe(false);
  });

  it("is not blocked the instant the first template is published", () => {
    // The regression that would make the rollout unshippable.
    expect(computeCharterStatus(never(), at("2026-01-01")).writeBlocked).toBe(false);
  });

  it("gives a newly created association its own runway", () => {
    const s = computeCharterStatus(never({ orgCreatedAt: at("2027-03-01") }), at("2027-03-02"));
    expect(s.expiresOn).toBe("2027-04-30");
    expect(s.writeBlocked).toBe(false);
  });

  it("is blocked once runway plus grace have run out", () => {
    expect(computeCharterStatus(never(), at("2026-04-01")).writeBlocked).toBe(true);
  });

  /**
   * The rentrée sequence that started this: the BDE publishes both charters
   * before a single A&C has been given dashboard access. Those organizations
   * cannot download the charter, cannot upload it back, and cannot be told about
   * it, yet the runway used to start at publication, so they were chased by mail
   * at T-30 and blocked on day 91 without ever having been able to act.
   */
  describe("before anyone can act for the organization", () => {
    const noAccess = (over: Partial<CharterFacts> = {}) => never({ firstAccessAt: null, ...over });

    it("does not start the runway, whatever the template's age", () => {
      const s = computeCharterStatus(noAccess(), at("2026-06-01"));
      expect(s.expiresOn).toBe(addDays("2026-06-01", CHARTER_ONBOARDING_DAYS));
      expect(s.state).toBe("MISSING");
      expect(s.writeBlocked).toBe(false);
    });

    it("can never be blocked, however long the template has been published", () => {
      expect(computeCharterStatus(noAccess(), at("2030-01-01")).writeBlocked).toBe(false);
    });

    it("is never due a reminder: the deadline stays a full window out", () => {
      // What the sweep reads. `dueKind` only fires inside 30 days.
      expect(computeCharterStatus(noAccess(), at("2027-01-01")).daysUntilExpiry).toBe(
        CHARTER_ONBOARDING_DAYS,
      );
    });

    it("ignores a re-sign deadline it could not have met", () => {
      const s = computeCharterStatus(
        noAccess({
          template: { id: TEMPLATE_ID, publishedAt: at("2026-01-01"), resignBy: "2026-02-01" },
        }),
        at("2026-06-01"),
      );
      expect(s.expiresOn).toBe(addDays("2026-06-01", CHARTER_ONBOARDING_DAYS));
      expect(s.writeBlocked).toBe(false);
    });

    it("starts the runway on the day access is granted, not on publication", () => {
      // Template published in January, first person given access on 1 June:
      // 60 days from June, not a deadline that elapsed in March.
      const s = computeCharterStatus(never({ firstAccessAt: at("2026-06-01") }), at("2026-06-02"));
      expect(s.expiresOn).toBe("2026-07-31");
      expect(s.reason).toBe("ONBOARDING");
      expect(s.writeBlocked).toBe(false);
    });

    it("does not give the runway back when that access is later revoked", () => {
      // `firstAccessAt` is a min over every row, revoked included, so an org that
      // could act in June is still on June's clock in September.
      const s = computeCharterStatus(never({ firstAccessAt: at("2026-06-01") }), at("2026-09-01"));
      expect(s.writeBlocked).toBe(true);
    });
  });

  it("honours an earlier BDE re-sign deadline over the runway", () => {
    const s = computeCharterStatus(
      never({
        template: { id: TEMPLATE_ID, publishedAt: at("2026-01-01"), resignBy: "2026-02-01" },
      }),
      at("2026-01-15"),
    );
    expect(s.expiresOn).toBe("2026-02-01");
    expect(s.reason).toBe("TEMPLATE_UPDATED");
  });

  it("ignores every passation ever recorded, having no charter to invalidate", () => {
    // Guards the rentree sequence: a bureau records its September handover, then
    // the BDE publishes the first template. Counting that passation would put
    // the block date in the past on day one.
    const s = computeCharterStatus(
      never({ latestPassationRecordedAt: at("2025-09-01") }),
      at("2026-01-15"),
    );
    expect(s.reason).toBe("ONBOARDING");
    expect(s.writeBlocked).toBe(false);
  });
});

describe("trigger 1, the BDE publishes a new template version", () => {
  const onOldTemplate = (resignBy: string | null) =>
    facts({ template: { id: "tpl-2", publishedAt: at("2026-08-01"), resignBy } });

  it("does nothing without a re-sign date: the org renews at its own expiry", () => {
    const s = computeCharterStatus(onOldTemplate(null), at("2026-09-04"));
    expect(s.expiresOn).toBe("2027-06-01");
    expect(s.reason).toBe("NATURAL");
  });

  it("pulls the deadline in when a re-sign date is set", () => {
    const s = computeCharterStatus(onOldTemplate("2026-11-01"), at("2026-09-04"));
    expect(s.expiresOn).toBe("2026-11-01");
    expect(s.reason).toBe("TEMPLATE_UPDATED");
    expect(s.writeBlocked).toBe(false);
  });

  it("never pushes a nearer natural expiry out", () => {
    const s = computeCharterStatus(onOldTemplate("2028-01-01"), at("2026-09-04"));
    expect(s.expiresOn).toBe("2027-06-01");
    expect(s.reason).toBe("NATURAL");
  });

  it("leaves an org already on the current template alone", () => {
    const s = computeCharterStatus(
      facts({
        template: { id: TEMPLATE_ID, publishedAt: at("2026-08-01"), resignBy: "2026-11-01" },
      }),
      at("2026-09-04"),
    );
    expect(s.expiresOn).toBe("2027-06-01");
    expect(s.reason).toBe("NATURAL");
  });
});

describe("trigger 2, a passation is recorded", () => {
  it("pulls the deadline to the day the handover was recorded", () => {
    const s = computeCharterStatus(
      facts({ latestPassationRecordedAt: at("2026-11-15") }),
      at("2026-11-20"),
    );
    expect(s.expiresOn).toBe("2026-11-15");
    expect(s.reason).toBe("PASSATION");
    expect(s.state).toBe("GRACE");
    expect(s.writeBlocked).toBe(false);
  });

  it("gives the new president the full grace window, then blocks", () => {
    const p = facts({ latestPassationRecordedAt: at("2026-11-15") });
    expect(computeCharterStatus(p, at("2026-12-14")).writeBlocked).toBe(false);
    expect(computeCharterStatus(p, at("2026-12-15")).writeBlocked).toBe(true);
  });

  it("ignores a passation predating the charter it would invalidate", () => {
    // Signed under the current bureau: the handover that brought them in is not
    // a reason to make them sign again.
    const s = computeCharterStatus(
      facts({ latestPassationRecordedAt: at("2026-05-01") }),
      at("2026-09-04"),
    );
    expect(s.reason).toBe("NATURAL");
  });

  it("still gives 30 days when the handover is recorded months late", () => {
    // The trap this design exists to avoid: anchoring on a user-supplied
    // passation_date of 2026-05-20 would put the block date in the past and
    // block the association the instant it saved the form.
    const recordedLate = facts({ latestPassationRecordedAt: at("2026-11-20") });
    const s = computeCharterStatus(recordedLate, at("2026-11-20"));
    expect(s.writeBlocked).toBe(false);
    expect(s.blocksOn).toBe("2026-12-20");
  });
});

describe("the deadline is the minimum over triggers, never last-writer-wins", () => {
  it("does not let a passation unblock an association already blocked for expiry", () => {
    // The security case. Expiry 2026-12-31, blocked from 2027-01-30. On
    // 2027-02-05 the org records a passation; a recompute that simply wrote
    // passation + 30 would move the deadline out and hand back write access.
    const s = computeCharterStatus(
      facts({
        activeCharter: {
          templateId: TEMPLATE_ID,
          templateOrgType: "ASSOCIATION",
          validUntil: "2026-12-31",
          validatedAt: at("2025-12-31"),
        },
        latestPassationRecordedAt: at("2027-02-05"),
      }),
      at("2027-02-05"),
    );
    expect(s.expiresOn).toBe("2026-12-31");
    expect(s.reason).toBe("NATURAL");
    expect(s.writeBlocked).toBe(true);
  });

  it("picks whichever of three live triggers lands first", () => {
    const s = computeCharterStatus(
      facts({
        template: { id: "tpl-2", publishedAt: at("2026-08-01"), resignBy: "2026-12-01" },
        latestPassationRecordedAt: at("2026-10-01"),
      }),
      at("2026-10-05"),
    );
    expect(s.expiresOn).toBe("2026-10-01");
    expect(s.reason).toBe("PASSATION");
  });
});

describe("a BDE extension", () => {
  it("pushes the block date out and unblocks", () => {
    const s = computeCharterStatus(facts({ extensionUntil: "2027-09-01" }), at("2027-07-15"));
    expect(s.blocksOn).toBe("2027-09-01");
    expect(s.writeBlocked).toBe(false);
  });

  it("can only ever be generous, never bring the block forward", () => {
    const s = computeCharterStatus(facts({ extensionUntil: "2027-06-05" }), at("2027-06-20"));
    expect(s.blocksOn).toBe("2027-07-01");
    expect(s.writeBlocked).toBe(false);
  });
});

describe("nextValidUntil, the renewal arithmetic", () => {
  const today = "2027-06-01";

  it("gives a first-ever charter a full term from today", () => {
    expect(nextValidUntil(null, today, CHARTER_VALIDITY_DAYS)).toBe(
      addDays(today, CHARTER_VALIDITY_DAYS),
    );
  });

  it("restarts the clock for a charter that already lapsed", () => {
    expect(nextValidUntil("2027-01-01", today, CHARTER_VALIDITY_DAYS)).toBe(
      addDays(today, CHARTER_VALIDITY_DAYS),
    );
  });

  it("carries unused days over when renewing on the last day", () => {
    expect(nextValidUntil("2027-06-02", today, CHARTER_VALIDITY_DAYS)).toBe("2028-06-01");
  });

  it("carries the full window over at exactly T-60", () => {
    expect(nextValidUntil("2027-07-31", today, CHARTER_VALIDITY_DAYS)).toBe("2028-07-30");
  });

  it("caps the carry-over at 60 days for a very early renewal", () => {
    // T-90. The anchor clamps to today + 60, so the org gets previous + 335 and
    // its anniversary drifts slightly EARLIER, never later. This is the property
    // that keeps the formula from compounding year over year.
    const result = nextValidUntil("2027-08-30", today, CHARTER_VALIDITY_DAYS)!;
    expect(result).toBe("2028-07-30");
    expect(daysBetween("2027-08-30", result)).toBe(335);
  });

  it("never returns less than a full term from today", () => {
    for (const previous of ["2027-06-02", "2027-07-31", "2027-08-30", "2029-01-01"]) {
      expect(
        nextValidUntil(previous, today, CHARTER_VALIDITY_DAYS)! >=
          addDays(today, CHARTER_VALIDITY_DAYS),
      ).toBe(true);
    }
  });

  it("is monotone: renewing later never yields a later expiry", () => {
    const days = ["2027-04-01", "2027-05-01", "2027-06-01"];
    const results = days.map((d) => nextValidUntil("2027-07-15", d, CHARTER_VALIDITY_DAYS));
    expect(results).toEqual([...results].sort());
  });

  it("stamps no expiry at all when no validity is configured", () => {
    expect(nextValidUntil(null, today, null)).toBeNull();
    expect(nextValidUntil("2027-07-31", today, null, true)).toBeNull();
  });

  it("lifts the cap when the BDE forced the re-signature", () => {
    // A new template version or a passation is the BDE's decision, so the
    // association keeps every day it had already earned.
    expect(nextValidUntil("2028-01-01", today, CHARTER_VALIDITY_DAYS, true)).toBe("2028-12-31");
  });

  it("still restarts from today when a forced renewal comes after expiry", () => {
    expect(nextValidUntil("2027-01-01", today, CHARTER_VALIDITY_DAYS, true)).toBe(
      addDays(today, CHARTER_VALIDITY_DAYS),
    );
  });
});

describe("the clocks the BDE has not set", () => {
  // The default regime: nothing configured, so nothing expires and nothing is
  // ever blocked. The charter is still required and still asked for.
  const off = (over: Partial<CharterFacts> = {}) => facts({ limits: NO_CHARTER_LIMITS, ...over });

  it("leaves a signed charter valid with no deadline", () => {
    const s = computeCharterStatus(off(), at("2030-01-01"));
    expect(s).toMatchObject({
      state: "VALID",
      requiresCharter: true,
      expiresOn: null,
      blocksOn: null,
      daysUntilExpiry: null,
      writeBlocked: false,
    });
  });

  it("ignores a valid_until stamped while a validity was in force", () => {
    // Long past its stored expiry: turning the clock off has to release the
    // orgs it was changed for, not just future signatures.
    expect(computeCharterStatus(off(), at("2029-01-01")).writeBlocked).toBe(false);
  });

  it("puts a never-signed org on no clock at all", () => {
    const s = computeCharterStatus(off({ activeCharter: null }), at("2030-01-01"));
    expect(s.state).toBe("MISSING");
    expect(s.expiresOn).toBeNull();
    expect(s.writeBlocked).toBe(false);
  });

  it("still honours a re-sign date the BDE typed by hand", () => {
    // An explicit date is a decision, not one of the clocks.
    const s = computeCharterStatus(
      off({
        activeCharter: null,
        template: { id: TEMPLATE_ID, publishedAt: at("2026-01-01"), resignBy: "2026-03-01" },
      }),
      at("2026-02-01"),
    );
    expect(s.expiresOn).toBe("2026-03-01");
    expect(s.reason).toBe("TEMPLATE_UPDATED");
  });

  it("warns past that date but never stops the writes, with no grace set", () => {
    const s = computeCharterStatus(
      off({
        activeCharter: null,
        template: { id: TEMPLATE_ID, publishedAt: at("2026-01-01"), resignBy: "2026-03-01" },
      }),
      at("2027-01-01"),
    );
    expect(s.state).toBe("GRACE");
    expect(s.blocksOn).toBeNull();
    expect(s.writeBlocked).toBe(false);
  });

  it("counts from the SIGNATURE when the validity is switched on later", () => {
    // Signed while no clock ran, so nothing was stamped. Switching the validity
    // on must not declare it expired today and block the whole fleet.
    const s = computeCharterStatus(
      facts({
        limits: { validityDays: 365, graceDays: 30, onboardingDays: null },
        activeCharter: {
          templateId: TEMPLATE_ID,
          templateOrgType: "ASSOCIATION",
          validUntil: null,
          validatedAt: at("2026-06-01"),
        },
      }),
      at("2026-07-01"),
    );
    expect(s.expiresOn).toBe("2027-06-01");
    expect(s.state).toBe("VALID");
    expect(s.writeBlocked).toBe(false);
  });

  it("still treats a charter with no signature date at all as a repair case", () => {
    const s = computeCharterStatus(
      facts({
        limits: { validityDays: 365, graceDays: 30, onboardingDays: null },
        activeCharter: {
          templateId: TEMPLATE_ID,
          templateOrgType: "ASSOCIATION",
          validUntil: null,
          validatedAt: null,
        },
      }),
      at("2026-07-01"),
    );
    expect(s.expiresOn).toBe("2026-07-01");
  });

  it("blocks again the moment a grace window is configured", () => {
    const s = computeCharterStatus(
      facts({
        limits: { validityDays: 365, graceDays: 30, onboardingDays: null },
      }),
      at("2027-08-01"),
    );
    expect(s.writeBlocked).toBe(true);
  });
});
