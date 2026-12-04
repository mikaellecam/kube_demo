import { describe, expect, it } from "vitest";
import { healthScore, latest, moneyFor, totalsOf, withScore } from "./ac-overview.service";
import type { AcHealthDto, AcOverviewRowDto } from "../dto/ac-overview.dto";

const health = (over: Partial<AcHealthDto> = {}): Omit<AcHealthDto, "score"> => ({
  serviceAccountCount: 0,
  accessCount: 2,
  fiche: { card: { live: true, open: null }, detail: { live: true, open: null } },
  categories: [{ id: "c1", slug: "sport", name: "Sport" }],
  hasPin: true,
  memberCount: 12,
  ...over,
});

const row = (over: Partial<AcOverviewRowDto> = {}): AcOverviewRowDto => ({
  org: {
    id: "o1",
    name: "Caribou Quest",
    slug: "caribou-quest",
    type: "CLUB",
    status: "ACTIVE",
    contactEmail: null,
  },
  logoUrl: null,
  health: withScore(health()),
  activity: {
    events: { total: 0, upcoming: 0, lastAt: null },
    posts: { published: 0, lastAt: null },
    subscribers: 0,
    lastSignOfLife: null,
  },
  money: {
    subvention: { allocated: "0.00", spent: "0.00", remaining: "0.00" },
    expenseReports: { pending: 0, approvedTotal: "0.00" },
  },
  todo: { fiches: 0, events: 0, posts: 0, treasuryRequests: 0, expenseReports: 0, total: 0 },
  ...over,
});

describe("healthScore", () => {
  it("scores a fully set-up club 5/5", () => {
    expect(healthScore(health())).toBe(5);
  });

  it("counts each missing step", () => {
    expect(healthScore(health({ hasPin: false }))).toBe(4);
    expect(healthScore(health({ categories: [] }))).toBe(4);
    expect(healthScore(health({ memberCount: 0 }))).toBe(4);
    expect(
      healthScore(
        health({
          fiche: { card: { live: false, open: "DRAFT" }, detail: { live: false, open: null } },
        }),
      ),
    ).toBe(4);
  });

  it("scores access as done once anybody can act for the org", () => {
    // People act with their own login now, so several is the normal state and
    // only nobody at all is a gap. The legacy shared-login count no longer scores.
    expect(healthScore(health({ accessCount: 1 }))).toBe(5);
    expect(healthScore(health({ accessCount: 7 }))).toBe(5);
    expect(healthScore(health({ accessCount: 0 }))).toBe(4);
    expect(healthScore(health({ accessCount: 0, serviceAccountCount: 1 }))).toBe(4);
  });

  it("does not count a pending fiche edit as a live fiche", () => {
    const pendingOnly = health({
      fiche: { card: { live: false, open: "PENDING" }, detail: { live: false, open: null } },
    });
    expect(healthScore(pendingOnly)).toBe(4);
  });

  it("counts a live fiche even while an edit is pending", () => {
    // A club already visible in the app is set up; a queued edit is the BDE's
    // problem (it lands in `todo`), not a regression of the club's completeness.
    const liveAndPending = health({
      fiche: { card: { live: true, open: "PENDING" }, detail: { live: true, open: null } },
    });
    expect(healthScore(liveAndPending)).toBe(5);
  });
});

describe("moneyFor", () => {
  const ndf = { pending: 1, approvedTotal: "40.00" };

  it("leaves a club what its subvention has not paid out yet", () => {
    const money = moneyFor({ type: "CLUB" }, "1000.00", { expense: "300.00" }, ndf);
    expect(money.subvention).toEqual({
      allocated: "1000.00",
      spent: "300.00",
      remaining: "700.00",
    });
  });

  it("lets remaining go negative rather than clamping it", () => {
    const money = moneyFor({ type: "CLUB" }, "100.00", { expense: "140.00" }, ndf);
    expect(money.subvention.remaining).toBe("-40.00");
  });

  it("reports null, not zero, for an association's spending", () => {
    // An association banks its own money: the BDE ledger has nothing to say
    // about it. "0.00" would read as "spent nothing", which is a claim we
    // cannot make.
    const money = moneyFor({ type: "ASSOCIATION" }, "500.00", { expense: "300.00" }, ndf);
    expect(money.subvention).toEqual({ allocated: "500.00", spent: null, remaining: null });
    // The subvention the BDE granted is still ours to report, and so are NDFs
    // charged to the BDE.
    expect(money.expenseReports).toEqual(ndf);
  });

  it("treats a club with no ledger rows as having spent nothing", () => {
    const money = moneyFor({ type: "CLUB" }, "200.00", undefined, ndf);
    expect(money.subvention.spent).toBe("0.00");
    expect(money.subvention.remaining).toBe("200.00");
  });
});

describe("latest", () => {
  it("picks the later timestamp", () => {
    expect(latest("2026-01-01T00:00:00.000Z", "2026-06-01T00:00:00.000Z")).toBe(
      "2026-06-01T00:00:00.000Z",
    );
  });

  it("falls back to whichever side exists", () => {
    expect(latest(null, "2026-06-01T00:00:00.000Z")).toBe("2026-06-01T00:00:00.000Z");
    expect(latest("2026-06-01T00:00:00.000Z", null)).toBe("2026-06-01T00:00:00.000Z");
    expect(latest(null, null)).toBeNull();
  });
});

describe("totalsOf", () => {
  it("counts the setup gaps the pôle chases", () => {
    const totals = totalsOf([
      row(),
      row({ health: withScore(health({ accessCount: 0 })) }),
      row({
        org: {
          id: "o3",
          name: "BDA",
          slug: "bda",
          type: "ASSOCIATION",
          status: "ACTIVE",
          contactEmail: null,
        },
        health: withScore(
          health({
            memberCount: 0,
            fiche: {
              card: { live: false, open: null },
              detail: { live: false, open: null },
            },
          }),
        ),
      }),
    ]);
    expect(totals.orgs).toBe(3);
    expect(totals.clubs).toBe(2);
    expect(totals.associations).toBe(1);
    expect(totals.withoutAccess).toBe(1);
    expect(totals.withoutLiveFiche).toBe(1);
    expect(totals.withoutMembers).toBe(1);
    // 5 (complete) + 4 (nobody with access) + 3 (no fiche, no members) over 3.
    expect(totals.averageHealth).toBe("4.0");
  });

  it("sums money and skips an association's null remaining", () => {
    const club = row({
      money: {
        subvention: { allocated: "1000.00", spent: "100.00", remaining: "900.00" },
        expenseReports: { pending: 0, approvedTotal: "0.00" },
      },
    });
    const asso = row({
      money: {
        subvention: { allocated: "500.00", spent: null, remaining: null },
        expenseReports: { pending: 0, approvedTotal: "0.00" },
      },
    });
    const totals = totalsOf([club, asso]);
    expect(totals.subventionAllocated).toBe("1500.00");
    // The association contributes nothing to "remaining" rather than counting
    // as zero-spent and inflating it by its full allocation.
    expect(totals.subventionRemaining).toBe("900.00");
  });

  it("rolls up the work waiting on the BDE", () => {
    const totals = totalsOf([
      row({
        todo: { fiches: 1, events: 2, posts: 0, treasuryRequests: 1, expenseReports: 0, total: 4 },
      }),
      row({
        todo: { fiches: 0, events: 0, posts: 3, treasuryRequests: 0, expenseReports: 1, total: 4 },
      }),
    ]);
    expect(totals.todo).toBe(8);
  });

  it("does not divide by zero when there are no clubs", () => {
    const totals = totalsOf([]);
    expect(totals.orgs).toBe(0);
    expect(totals.averageHealth).toBe("0.0");
    expect(totals.subventionAllocated).toBe("0.00");
  });
});
