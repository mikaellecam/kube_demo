import { describe, expect, it, vi } from "vitest";
import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { Database } from "@common/database/database.module";
import type { FilesService } from "@common/files/files.service";
import type { MailService } from "@common/mail/mail.service";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import type { AcMandatesService } from "@modules/organizations/services/ac-mandates.service";
import type { StudentsService } from "@modules/students/services/students.service";
import type { AppSubmissionsService } from "@modules/application/content/services/app-submissions.service";
import type { OrgMembershipsService } from "@modules/memberships/services/org-memberships.service";
import type { AcMemberRolesService } from "@modules/ac-structure/services/ac-member-roles.service";
import { MandateService } from "@common/mandate/mandate.service";
import { ALL_WRITE, AcAccessService } from "./ac-access.service";

/**
 * Drizzle double for a service that issues many differently shaped queries:
 * every builder call returns the chain, and each AWAITED query consumes the
 * next queued result. `transaction(cb)` runs `cb` on the same chain. `updates`
 * counts `update()` calls, which is what the revocation tests assert on.
 */
function queueDb(results: unknown[]) {
  const queue = [...results];
  const seen = { updates: 0, inserts: 0 };
  const chain: Record<string | symbol, unknown> = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
          const next = queue.length ? queue.shift() : [];
          return (resolve: (v: unknown) => unknown) => resolve(next);
        }
        if (prop === "transaction") return (cb: (tx: unknown) => unknown) => cb(chain);
        if (prop === "update") seen.updates += 1;
        if (prop === "insert") seen.inserts += 1;
        return () => chain;
      },
    },
  );
  return { db: chain as unknown as Database, seen, remaining: () => queue.length };
}

const ORG = "org-1";

const acting = (over: Partial<AuthenticatedUser> = {}): AuthenticatedUser => ({
  sub: "user-1",
  email: "lea@gmail.com",
  name: "Léa",
  groups: ["students"],
  group: AuthGroup.AC_ACCOUNT,
  orgId: ORG,
  isRoleAccount: false,
  fullAccess: false,
  grants: [],
  impersonator: null,
  ...over,
});

function build(opts: {
  results?: unknown[];
  personId?: string | null;
  liveIdentity?: boolean;
  /** The running term `AcMandatesService.currentFor` returns; null = none recorded. */
  officers?: {
    mandateYear: string;
    presidentMembershipId: string | null;
    treasurerMembershipId: string | null;
  } | null;
  mailFails?: boolean;
  /** A term recorded for the computed year whose handover has already passed. */
  recordedTerm?: { id: string; mandateYear: string } | null;
}) {
  const { db, seen, remaining } = queueDb(opts.results ?? []);
  const students = {
    findIdByAuthUser: vi.fn(() =>
      Promise.resolve(opts.personId === undefined ? "person-1" : opts.personId),
    ),
    hasLiveIdentity: vi.fn(() => Promise.resolve(opts.liveIdentity ?? true)),
  } as unknown as StudentsService;
  const currentFor = vi.fn(() => Promise.resolve(opts.officers ?? null));
  const createMandate = vi.fn(() => Promise.resolve({ id: "mandate-1" }));
  const findByYear = vi.fn(() => Promise.resolve(opts.recordedTerm ?? null));
  const mandates = {
    currentFor,
    create: createMandate,
    findByYear,
  } as unknown as AcMandatesService;
  const send = vi.fn(() =>
    opts.mailFails ? Promise.reject(new Error("smtp down")) : Promise.resolve(),
  );
  const mail = { send } as unknown as MailService;
  const createMembership = vi.fn(() => Promise.resolve({ id: "m-new" }));
  const memberships = { create: createMembership } as unknown as OrgMembershipsService;
  const setOfficer = vi.fn(() => Promise.resolve());
  const roles = { setOfficer } as unknown as AcMemberRolesService;
  const submissions = {
    getLiveAcProfiles: vi.fn(() => Promise.resolve(new Map())),
    // No live fiche: the welcome mail falls back to the BDE logo alone.
    getLiveSection: vi.fn(() => Promise.resolve(null)),
  } as unknown as AppSubmissionsService;
  const files = {
    resolveInBucket: vi.fn(() => "/dev/null"),
  } as unknown as FilesService;
  const service = new AcAccessService(
    db,
    students,
    mandates,
    mail,
    files,
    submissions,
    memberships,
    roles,
    new MandateService(),
  );
  return {
    service,
    seen,
    remaining,
    currentFor,
    createMandate,
    setOfficer,
    send,
    createMembership,
  };
}

describe("AcAccessService.assertManager (officers only)", () => {
  it("never restricts the BDE side, and reads nothing to decide it", async () => {
    const { service, currentFor } = build({});
    await expect(
      service.assertManager(acting({ group: AuthGroup.BDE_STAFF, orgId: null }), ORG),
    ).resolves.toBeUndefined();
    expect(currentFor).not.toHaveBeenCalled();
  });

  it("lets an impersonating BDI and the org's own role account through", async () => {
    const { service } = build({});
    await expect(
      service.assertManager(acting({ impersonator: { sub: "bdi", email: "b@x", name: "B" } }), ORG),
    ).resolves.toBeUndefined();
    await expect(
      service.assertManager(acting({ isRoleAccount: true }), ORG),
    ).resolves.toBeUndefined();
  });

  const term = (over: Partial<NonNullable<Parameters<typeof build>[0]["officers"]>> = {}) => ({
    mandateYear: "2026-2027",
    presidentMembershipId: null,
    treasurerMembershipId: null,
    ...over,
  });

  // Query order inside officerMembershipIds: [no term only: newest chart year],
  // then the officer seats of that year; then mayManage's own membership check.

  it("is in bootstrap mode while no officer is linked, on the term or the chart", async () => {
    const { service } = build({ officers: term(), results: [[]] });
    await expect(service.assertManager(acting(), ORG)).resolves.toBeUndefined();
  });

  it("is in bootstrap mode for a brand-new org with no term and no chart", async () => {
    const { service } = build({ officers: null, results: [[{ year: null }]] });
    await expect(service.assertManager(acting(), ORG)).resolves.toBeUndefined();
  });

  it("admits the person holding the président seat on the term", async () => {
    const { service } = build({
      officers: term({ presidentMembershipId: "m-pres" }),
      results: [[], [{ id: "m-pres" }]],
    });
    await expect(service.assertManager(acting(), ORG)).resolves.toBeUndefined();
  });

  it("refuses any other member once an officer is linked", async () => {
    const { service } = build({
      officers: term({ presidentMembershipId: "m-pres", treasurerMembershipId: "m-treas" }),
      results: [[], []],
    });
    await expect(service.assertManager(acting(), ORG)).rejects.toMatchObject({
      response: { code: "AC_OFFICERS_ONLY" },
    });
  });

  /**
   * The gap this read closes: `syncOfficer` skips a year with no recorded term,
   * so a président named only in the organigramme never reached `ac_mandates`,
   * and the org stayed open to every member.
   */
  it("locks as soon as a président is named in the organigramme, term or not", async () => {
    const { service } = build({
      officers: null,
      results: [[{ year: "2026-2027" }], [{ membershipId: "m-chart" }], []],
    });
    await expect(service.assertManager(acting(), ORG)).rejects.toMatchObject({
      response: { code: "AC_OFFICERS_ONLY" },
    });
  });

  it("admits the président named in the organigramme", async () => {
    const { service } = build({
      officers: term(),
      results: [[{ membershipId: "m-chart" }], [{ id: "m-chart" }]],
    });
    await expect(service.assertManager(acting(), ORG)).resolves.toBeUndefined();
  });

  it("refuses a login with no fiche once an officer is linked", async () => {
    const { service } = build({
      personId: null,
      officers: term({ presidentMembershipId: "m-pres" }),
      results: [[]],
    });
    await expect(service.assertManager(acting(), ORG)).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe("AcAccessService.grant", () => {
  const liveOrg = [{ id: ORG, name: "Robotique", type: "CLUB", contactEmail: null }];

  it("refuses somebody who cannot sign in yet", async () => {
    const { service } = build({ results: [liveOrg], liveIdentity: false });
    await expect(service.grant(ORG, "person-2", "user-1", "ORG")).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("limits the org's own toggle to its roster", async () => {
    const { service, seen } = build({ results: [liveOrg, []] });
    await expect(service.grant(ORG, "person-2", "user-1", "ORG")).rejects.toThrow(/effectif/);
    expect(seen.inserts).toBe(0);
  });

  it("lets the BDE name anyone, which is what bootstrapping needs", async () => {
    const { service, seen } = build({ results: [liveOrg, []] });
    await expect(service.grant(ORG, "person-2", "bde-1", "BDE")).resolves.toEqual({
      id: "person-2",
      orgId: ORG,
    });
    expect(seen.inserts).toBe(1);
  });

  it("refuses an org that has no dashboard space (archived, deleted, or the BDE)", async () => {
    const { service } = build({ results: [[]] });
    await expect(service.grant(ORG, "person-2", "bde-1", "BDE")).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe("AcAccessService.revoke", () => {
  it("will not let an org remove its last person with access", async () => {
    const { service, seen } = build({ results: [[{ others: 0 }]] });
    await expect(
      service.revoke(ORG, "person-1", "user-1", { keepOne: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(seen.updates).toBe(0);
  });

  it("404s when the person had no access", async () => {
    const { service } = build({ results: [[{ others: 2 }], []] });
    await expect(
      service.revoke(ORG, "person-9", "user-1", { keepOne: true }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("refuses an officer revoking their own access", async () => {
    // The seat stays in the organigramme, so `mayManage` would keep answering
    // "an officer exists" while the only person it names can no longer log in.
    const { service, seen } = build({ personId: "person-1" });
    await expect(
      service.revoke(ORG, "person-1", "user-1", { keepOne: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(seen.updates).toBe(0);
  });

  it("lets the BDE remove the last one", async () => {
    const { service } = build({ results: [[{ id: "a-1" }]] });
    await expect(service.revoke(ORG, "person-1", "bde-1", { keepOne: false })).resolves.toEqual({
      id: "person-1",
      orgId: ORG,
    });
  });
});

describe("AcAccessService.addPresident", () => {
  const liveOrg = [{ id: ORG, name: "Robotique", type: "CLUB", contactEmail: null }];
  const account = [{ email: "lea@gmail.com" }];
  const year = {
    mandateYear: "2026-2027",
    presidentMembershipId: null,
    treasurerMembershipId: null,
  };

  // Query order: org, the person's live login, access insert, [update when the
  // access already existed], their roster row for the term's year.

  it("refuses a person with no login: they cannot sign in to use it", async () => {
    const { service, seen } = build({ results: [liveOrg, []] });
    await expect(service.addPresident(ORG, "person-1", "bde-1")).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(seen.inserts).toBe(0);
  });

  it("opens a term when the org has none, and seats them in the chart", async () => {
    const { service, seen, createMandate, createMembership, setOfficer, send } = build({
      results: [liveOrg, account, [{ id: "a-1" }], []],
    });
    const res = await service.addPresident(ORG, "person-1", "bde-1");
    expect(res).toMatchObject({ id: "person-1", orgId: ORG, mailSent: true });
    expect(res.mandateYear).toMatch(/^\d{4}-\d{4}$/);
    expect(seen.inserts).toBe(1);
    expect(createMembership).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: ORG, studentId: "person-1", mandateYear: res.mandateYear }),
    );
    expect(createMandate).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({
        mandateYear: res.mandateYear,
        presidentMembershipId: "m-new",
        treasurerName: "Non renseigné",
      }),
      "bde-1",
    );
    expect(setOfficer).toHaveBeenCalledWith(ORG, "m-new", "PRESIDENT", "bde-1");
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: "lea@gmail.com" }));
  });

  it("keeps the running term and reuses their roster row", async () => {
    const { service, createMandate, createMembership, setOfficer } = build({
      results: [liveOrg, account, [{ id: "a-1" }], [{ id: "m-1" }]],
      officers: year,
    });
    await expect(service.addPresident(ORG, "person-1", "bde-1")).resolves.toMatchObject({
      mandateYear: "2026-2027",
    });
    expect(createMandate).not.toHaveBeenCalled();
    expect(createMembership).not.toHaveBeenCalled();
    expect(setOfficer).toHaveBeenCalledWith(ORG, "m-1", "PRESIDENT", "bde-1");
  });

  it("turns treasury on when the person already had access", async () => {
    const { service, seen } = build({
      results: [liveOrg, account, [], undefined, [{ id: "m-1" }]],
      officers: year,
    });
    await service.addPresident(ORG, "person-1", "bde-1");
    expect(seen.updates).toBe(1);
  });

  it("does not open a second term when this year already has one", async () => {
    // `currentFor` is null once the recorded handover has passed, but the row is
    // still there and the unique index would refuse a second one.
    const { service, createMandate, setOfficer } = build({
      results: [liveOrg, account, [{ id: "a-1" }], []],
      recordedTerm: { id: "m-old", mandateYear: "2026-2027" },
    });
    await service.addPresident(ORG, "person-1", "bde-1");
    expect(createMandate).not.toHaveBeenCalled();
    expect(setOfficer).toHaveBeenCalledWith(ORG, "m-new", "PRESIDENT", "bde-1");
  });

  it("keeps the access when the mail cannot go out", async () => {
    const { service, seen } = build({
      results: [liveOrg, account, [{ id: "a-1" }], [{ id: "m-1" }]],
      officers: year,
      mailFails: true,
    });
    await expect(service.addPresident(ORG, "person-1", "bde-1")).resolves.toMatchObject({
      mailSent: false,
    });
    expect(seen.inserts).toBe(1);
  });
});

describe("AcAccessService, somebody left the org", () => {
  const payload = { orgId: ORG, studentId: "person-1", userId: "user-1" };

  it("revokes on 'Passer en alumni'", async () => {
    const { service, seen } = build({ results: [undefined] });
    await service.onAlumnusRecorded(payload);
    expect(seen.updates).toBe(1);
  });

  it("keeps access while the person is still on another of the org's rosters", async () => {
    const { service, seen } = build({ results: [[{ id: "m-2026" }]] });
    await service.onMembershipArchived(payload);
    expect(seen.updates).toBe(0);
  });

  it("revokes once their last live roster row in the org is gone", async () => {
    const { service, seen } = build({ results: [[], undefined] });
    await service.onMembershipArchived(payload);
    expect(seen.updates).toBe(1);
  });
});

describe("AcAccessService module levels (GENERAL-108)", () => {
  const NONE = {
    application: null,
    events: null,
    treasury: null,
    organisation: null,
    inventory: null,
  };
  const READER = { ...NONE, treasury: GrantLevel.READ, events: GrantLevel.WRITE };
  const presidentTerm = {
    mandateYear: "2026-2027",
    presidentMembershipId: "m-1",
    treasurerMembershipId: null,
  };

  it("leaves a session that is not a person alone, and reads nothing to decide it", async () => {
    // The legacy shared login and impersonation carry no levels: they keep what
    // their group and org scoping gave them before the levels existed.
    const { service, currentFor } = build({});
    const shared = acting({ isRoleAccount: true });
    await expect(service.allows(shared, "organisation", GrantLevel.WRITE)).resolves.toBe(true);
    expect(currentFor).not.toHaveBeenCalled();
  });

  it("answers from the stored levels without the officer lookup when they cover it", async () => {
    const { service, currentFor } = build({});
    const user = acting({ acLevels: READER });
    await expect(service.allows(user, "treasury", GrantLevel.READ)).resolves.toBe(true);
    // Write implies read.
    await expect(service.allows(user, "events", GrantLevel.READ)).resolves.toBe(true);
    expect(currentFor).not.toHaveBeenCalled();
  });

  it("refuses what the stored levels do not cover, for somebody who is no officer", async () => {
    const { service } = build({
      // Organigramme seats for the year (none, the officer is on the term), then
      // the membership lookup, which finds nothing for this person.
      results: [[], []],
      officers: { ...presidentTerm, presidentMembershipId: "m-9" },
    });
    const user = acting({ acLevels: READER });
    await expect(service.allows(user, "treasury", GrantLevel.WRITE)).resolves.toBe(false);
  });

  /**
   * The rule a new bureau depends on. The président(e) and trésorier(e) hold
   * write everywhere by virtue of the role, computed live: a backfill would have
   * covered today's officers and left next year's locked out of their own space
   * on the day they took over.
   */
  it("admits an officer whose stored levels are all none", async () => {
    const { service } = build({ results: [[], [{ id: "m-1" }]], officers: presidentTerm });
    const user = acting({ acLevels: NONE });
    await expect(service.allows(user, "treasury", GrantLevel.WRITE)).resolves.toBe(true);
  });

  it("refuses the money to a session that is not a person, unlike every other module", async () => {
    // Neither the shared login nor impersonation held the old toggle, and the
    // levels were not the place to widen who reads the books.
    const { service } = build({});
    await expect(service.canAccessTreasury(acting({ isRoleAccount: true }))).resolves.toBe(false);
  });

  it("checks the money at the level asked: reading the books is not paying from them", async () => {
    const { service } = build({ results: [[], []], officers: null });
    const user = acting({ acLevels: READER });
    await expect(service.canAccessTreasury(user)).resolves.toBe(true);
    await expect(service.canAccessTreasury(user, GrantLevel.WRITE)).resolves.toBe(false);
  });

  it("shows an officer write everywhere, whatever is stored", async () => {
    const { service } = build({ results: [[], [{ id: "m-1" }]], officers: presidentTerm });
    await expect(service.effectiveLevels(acting({ acLevels: NONE }))).resolves.toEqual(ALL_WRITE);
  });

  it("refuses to lower an officer's levels, which their role would override anyway", async () => {
    const { service, seen } = build({ results: [[], [{ id: "m-1" }]], officers: presidentTerm });
    await expect(service.setLevels(ORG, "person-1", READER)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(seen.updates).toBe(0);
  });

  it("refuses levels for somebody with no dashboard access at all", async () => {
    // Levels NARROW dashboard access; they are never a way around it. In order:
    // the organigramme seats, then the update, which finds no live row.
    const { service } = build({ results: [[], []], officers: null });
    await expect(service.setLevels(ORG, "person-1", READER)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("reads no access as null, so SessionGuard does not substitute", async () => {
    const { service } = build({ results: [[]] });
    await expect(service.levelsFor("user-1", ORG)).resolves.toBeNull();
  });
});
