import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BadRequestException } from "@nestjs/common";
import { addDays, toIsoDate } from "@common/auth/charter-access";
import type { Database } from "@common/database/database.module";
import { MandateService } from "@common/mandate/mandate.service";
import type { AcMandatesService } from "@modules/organizations/services/ac-mandates.service";
import type { OrgMembershipsService } from "@modules/memberships/services/org-memberships.service";
import { AcPassationService, successorYear } from "./ac-passation.service";
import type { AcStructureService } from "./ac-structure.service";
import type { AcAlumniService } from "./ac-alumni.service";
import type { AcAccessService } from "@modules/ac-access/services/ac-access.service";

/** A database that must never be reached, proving a check refused first. */
const inertDb = new Proxy(
  {},
  {
    get() {
      throw new Error("database must not be touched");
    },
  },
) as Database;

type MandateRow = {
  id: string;
  orgId: string;
  mandateYear: string;
  passationDate: string | null;
  rosterCarriedAt: Date | null;
};

// Calendar days in EUROPE/PARIS, the same basis `state()` compares against via
// toIsoDate. The UTC day is a different day for two hours every evening, which
// silently turns the shift(0) case below into "yesterday".
const shift = (days: number) => addDays(toIsoDate(new Date()), days);

const mandate = (over: Partial<MandateRow> = {}): MandateRow => ({
  id: "m-1",
  orgId: "org-1",
  mandateYear: "2026-2027",
  passationDate: null,
  rosterCarriedAt: null,
  ...over,
});

/**
 * The one query `planBureau` can make: the refusal names the person, which is
 * what lets the client say "Alice Martin ne fait pas partie du nouvel effectif"
 * instead of quoting a uuid. Shaped exactly as `nameOf` issues it, so a query
 * built differently fails loudly rather than silently returning nothing.
 */
const dbNaming = (firstName: string, lastName: string): Database => {
  const chain = {
    select: () => chain,
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    limit: () => Promise.resolve([{ firstName, lastName }]),
  };
  return chain as unknown as Database;
};

function build(
  latest: MandateRow | null,
  roles: Record<string, unknown> = {},
  db: Database = inertDb,
) {
  const mandates = {
    latestFor: () => Promise.resolve(latest),
  } as unknown as AcMandatesService;
  const structure = {
    requireRole: (_orgId: string, roleId: string) => {
      const role = roles[roleId];
      if (!role) throw new Error(`unknown role ${roleId}`);
      return Promise.resolve(role);
    },
  } as unknown as AcStructureService;
  return new AcPassationService(
    db,
    mandates,
    {} as OrgMembershipsService,
    structure,
    {} as AcAlumniService,
    new MandateService(),
    {} as AcAccessService,
  );
}

describe("successorYear", () => {
  it("moves both halves forward", () => {
    expect(successorYear("2026-2027")).toBe("2027-2028");
    expect(successorYear("2099-2100")).toBe("2100-2101");
  });
});

/**
 * The batch's availability, which is the one place the clock must NOT be
 * consulted. `MandateService.currentAcMandate()` cuts A&C years over in August
 * while the teams change around mid-May, so a May handover keyed on the clock
 * would carry a roster onto its own source rows.
 */
describe("AcPassationService.state", () => {
  it("is closed for an org with no mandate at all", async () => {
    const state = await build(null).state("org-1");
    expect(state.available).toBe(false);
    expect(state.reason).toMatch(/Enregistrez d'abord un mandat/);
  });

  it("is closed while no handover date has been recorded", async () => {
    const state = await build(mandate()).state("org-1");
    expect(state.available).toBe(false);
    expect(state.reason).toMatch(/date de passation/);
  });

  it("is closed while the handover is still in the future", async () => {
    const state = await build(mandate({ passationDate: shift(30) })).state("org-1");
    expect(state.available).toBe(false);
    expect(state.reason).toMatch(/prévue le/);
  });

  it("opens on the day of the handover, not the day after", async () => {
    // Deliberate overlap with `pickCurrent`, which is inclusive: a bureau
    // handing over this morning must be able to run the batch this afternoon.
    const state = await build(mandate({ passationDate: shift(0) })).state("org-1");
    expect(state.available).toBe(true);
  });

  it("opens once the handover has passed", async () => {
    const state = await build(mandate({ passationDate: shift(-1) })).state("org-1");
    expect(state.available).toBe(true);
    expect(state.fromMandateYear).toBe("2026-2027");
  });

  it("takes the target year from the mandate row, never from the clock", async () => {
    // 2020-2021 is years behind whatever MandateService would answer.
    const state = await build(
      mandate({ mandateYear: "2020-2021", passationDate: shift(-1) }),
    ).state("org-1");
    expect(state.toMandateYear).toBe("2021-2022");
  });

  it("re-locks once the roster has been carried", async () => {
    const state = await build(
      mandate({ passationDate: shift(-1), rosterCarriedAt: new Date("2027-05-16") }),
    ).state("org-1");
    expect(state.available).toBe(false);
    expect(state.reason).toMatch(/déjà été transmis/);
  });

  it("only ever considers the org's LATEST term", async () => {
    // Every historical mandate satisfies "passation_date <= today", so a looser
    // rule would unlock the batch on every past year the day this ships. The
    // service asks `latestFor`, which is the whole guard.
    const state = await build(mandate({ passationDate: shift(-3000) })).state("org-1");
    expect(state.available).toBe(true);
    expect(state.fromMandateYear).toBe("2026-2027");
  });
});

/**
 * Bureau validation runs BEFORE anything is written. The steps of the batch are
 * individually idempotent but not collectively atomic, so a refusal raised
 * halfway would leave part of an effectif carried into a mandate whose bureau
 * was never filled. That actually happened while this was being built.
 */
describe("AcPassationService, the bureau is validated before any write", () => {
  const ROLES = {
    "role-pres": { id: "role-pres", name: "Président", scope: "BUREAU", officerKind: "PRESIDENT" },
    "role-treso": {
      id: "role-treso",
      name: "Trésorier",
      scope: "BUREAU",
      officerKind: "TREASURER",
    },
    "role-pole": { id: "role-pole", name: "Responsable", scope: "POLE", officerKind: null },
  };
  const service = (staying: string[], db?: Database) => {
    const s = build(mandate({ passationDate: shift(-1) }), ROLES, db) as unknown as {
      planBureau(orgId: string, seats: unknown[], stayingIds: Set<string>): Promise<unknown>;
    };
    return (seats: unknown[]) => s.planBureau("org-1", seats, new Set(staying));
  };

  const filled = [
    { roleId: "role-pres", membershipId: "m-a" },
    { roleId: "role-treso", membershipId: "m-b" },
  ];

  it("accepts a complete bureau of people who are staying", async () => {
    await expect(service(["m-a", "m-b"])(filled)).resolves.toBeTruthy();
  });

  it("refuses a seat given to somebody who is leaving", async () => {
    // Carrying the outgoing président into the new term is exactly how
    // `ac_mandates.president_membership_id` ends up naming last year's bureau
    // with nothing looking wrong.
    const refuse = service(["m-b"], dbNaming("Alice", "Martin"));
    await expect(refuse(filled)).rejects.toThrow(BadRequestException);
    await expect(refuse(filled)).rejects.toThrow(/Alice Martin ne fait pas partie/);
  });

  it("refuses a pôle role offered as a bureau seat", async () => {
    await expect(
      service(["m-a", "m-b"])([...filled, { roleId: "role-pole", membershipId: "m-a" }]),
    ).rejects.toThrow(/n'est pas un poste du bureau/);
  });

  it("refuses a bureau with no président", async () => {
    await expect(service(["m-b"])([{ roleId: "role-treso", membershipId: "m-b" }])).rejects.toThrow(
      /président/,
    );
  });

  it("refuses a bureau with no trésorier", async () => {
    await expect(service(["m-a"])([{ roleId: "role-pres", membershipId: "m-a" }])).rejects.toThrow(
      /trésorier/,
    );
  });

  it("accepts a typed name for an officer with no account yet", async () => {
    // The rentrée case: an incoming bureau may have nobody who has logged in.
    await expect(
      service([])([
        { roleId: "role-pres", name: "Chloé Petit" },
        { roleId: "role-treso", name: "Dan Roux" },
      ]),
    ).resolves.toBeTruthy();
  });

  it("refuses a whitespace-only name, which would satisfy a naive check", async () => {
    await expect(
      service([])([
        { roleId: "role-pres", name: "   " },
        { roleId: "role-treso", name: "Dan Roux" },
      ]),
    ).rejects.toThrow(/président/);
  });
});

/**
 * The three carry-forward rules, pinned against the source.
 *
 * They are structural rather than computed, so they cannot be asserted by
 * calling `run()` without doubling four services' worth of Drizzle. Reading the
 * file is how this repo already pins its other "must never be true" rules
 * (grant-coverage, charter-write-block-coverage, full-access), and it catches
 * exactly the edits that would break them: each of the three below is one
 * deleted line away, and each failure is invisible from every screen.
 */
describe("AcPassationService, the rules a passation must not lose", () => {
  const src = readFileSync(join(__dirname, "ac-passation.service.ts"), "utf8");
  const body = (name: string) => {
    const start = src.indexOf(`private async ${name}(`);
    expect(start, `${name} not found`).toBeGreaterThan(-1);
    const next = src.indexOf("\n  private async ", start + 1);
    return src.slice(start, next === -1 ? src.length : next);
  };

  it("carries POLE-scope rôles and nothing else", () => {
    // Without the filter the outgoing président is carried into the new mandate,
    // the officer sync stamps them onto it, and `hasUnlinkedOfficer` reads false
    // so /mon-organisation, the BDE org page and the chart all agree on the
    // wrong person.
    expect(body("carryPoleRoles")).toContain('eq(acMemberRoles.scope, "POLE")');
  });

  it("fills the bureau only from the explicitly validated plan", () => {
    const apply = body("applyBureau");
    expect(apply).toContain("plan.seats");
    // It must read the plan, never the raw request.
    expect(apply).not.toContain("dto.bureau");
  });

  it("never archives anything: leaving is not archiving", () => {
    // The whole file. Wiring the "Part" tick to RostersService.archive would
    // empty the OUTGOING mandate's organigramme and drop the member-card
    // affiliation, and there is no unarchive on the service to undo it.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toContain("archive(");
    expect(code).not.toContain("archivedAt:");
    expect(code).not.toContain("archived_at");
  });

  it("records a leaver as an alumnus instead", () => {
    expect(src).toContain("this.alumni.record(");
  });

  it("validates the whole request before the first write", () => {
    // Phase A ahead of step 1. A refusal raised halfway would leave part of an
    // effectif carried into a mandate whose bureau was never filled, which is
    // what actually happened while this was being built.
    const run = src.slice(src.indexOf("async run("));
    expect(run.indexOf("this.planBureau(")).toBeLessThan(run.indexOf("this.memberships"));
  });

  it("refuses a request built from a different mandate year", () => {
    // The roster page has a year selector and the dialog lists whatever is on
    // screen. Ids from another year match nothing in the outgoing roster, so
    // every leaver would silently stay and the one-shot batch would re-lock on
    // that result.
    const run = src.slice(src.indexOf("async run("), src.indexOf("private async handOverAccess"));
    expect(run).toContain("dto.fromMandateYear !== state.fromMandateYear");
  });

  it("hands dashboard access to the incoming président", () => {
    // The outgoing bureau's access leaves with it (step 5 revokes an alumnus),
    // so without this the effectif is carried into a mandate nobody can act for.
    const run = src.slice(src.indexOf("async run("), src.indexOf("private async handOverAccess"));
    expect(run).toContain("this.handOverAccess(");
    expect(body("handOverAccess")).toContain("this.access.grant(");
  });

  it("builds the old-to-new membership map by SELECT, never from RETURNING", () => {
    // `onConflictDoNothing` returns only rows actually inserted, and the mandate
    // dialog pre-creates the incoming président and trésorier: taking the map
    // from RETURNING drops exactly the two people who matter most.
    const run = src.slice(src.indexOf("async run("), src.indexOf("private async carryPoleRoles"));
    expect(run).toContain("newIdByStudent");
    expect(run).not.toContain(".returning(");
  });
});
