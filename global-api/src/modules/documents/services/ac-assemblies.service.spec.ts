import { describe, expect, it } from "vitest";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import type { Database } from "@common/database/database.module";
import type { MandateService } from "@common/mandate/mandate.service";
import { AcAssembliesService } from "./ac-assemblies.service";
import type { AcQuorumRulesService } from "./ac-quorum-rules.service";

const ORG = "org-1";

/**
 * Every builder method returns the chain, and the chain itself is thenable: each
 * `await` pops the next configured result, in call order. That keeps the double
 * indifferent to WHICH terminal method a query ends on (`limit`, `groupBy`,
 * `orderBy`, `returning`, or a bare `where`), while still failing loudly if a
 * service issues more queries than the test accounted for.
 */
const dbSteps = (steps: unknown[], captured?: { inserted?: unknown; patched?: unknown }) => {
  let i = 0;
  const chain: Record<string, unknown> = {
    then: (resolve: (v: unknown) => void) => {
      if (i >= steps.length) throw new Error(`unexpected query #${i + 1}`);
      resolve(steps[i++]);
    },
  };
  for (const m of ["select", "from", "leftJoin", "where", "groupBy", "orderBy", "limit", "set"]) {
    chain[m] = () => chain;
  }
  chain.insert = () => ({
    values: (rows: unknown) => {
      if (captured) captured.inserted = rows;
      return { returning: () => chain };
    },
  });
  chain.update = () => ({
    set: (patch: unknown) => {
      if (captured) captured.patched = patch;
      return { where: () => ({ returning: () => chain }) };
    },
  });
  return chain as unknown as Database;
};

const inertDb = new Proxy(
  {},
  {
    get() {
      throw new Error("database must not be touched");
    },
  },
) as Database;

const row = (over: Record<string, unknown> = {}) => ({
  id: "a1",
  orgId: ORG,
  kind: "AGO",
  poleId: null,
  heldOn: "2027-03-12",
  startTime: null,
  endTime: null,
  location: null,
  title: null,
  notes: null,
  mandateId: "m1",
  quorumNumerator: null,
  quorumDenominator: null,
  createdAt: new Date(0),
  ...over,
});

const build = (opts: {
  db?: Database;
  rule?: { numerator: number; denominator: number } | null;
}) => {
  const rules = {
    forKind: () => Promise.resolve(opts.rule ?? null),
  } as unknown as AcQuorumRulesService;
  const mandate = { currentAcMandate: () => "2026-2027" } as unknown as MandateService;
  return new AcAssembliesService(opts.db ?? dbSteps([]), rules, mandate);
};

describe("AcAssembliesService.create", () => {
  it("stamps the org's default quorum for the kind", async () => {
    const captured: { inserted?: Record<string, unknown> } = {};
    const service = build({
      rule: { numerator: 1, denominator: 2 },
      db: dbSteps(
        [
          [{ id: "m1", year: "2026-2027", passation: null }], // mandateCovering
          [row({ quorumNumerator: 1, quorumDenominator: 2 })], // insert returning
          [{ mandateYear: "2026-2027", poleName: null, documentCount: 0 }], // hydrate
        ],
        captured,
      ),
    });
    await service.create(ORG, { kind: "AGO", heldOn: "2027-03-12" });
    expect(captured.inserted).toMatchObject({ quorumNumerator: 1, quorumDenominator: 2 });
  });

  it("leaves the quorum unset for a kind with no rule", async () => {
    const captured: { inserted?: Record<string, unknown> } = {};
    const service = build({
      rule: null,
      db: dbSteps(
        [[], [row()], [{ mandateYear: null, poleName: null, documentCount: 0 }]],
        captured,
      ),
    });
    await service.create(ORG, { kind: "BUREAU", heldOn: "2027-03-12" });
    expect(captured.inserted).toMatchObject({ quorumNumerator: null, quorumDenominator: null });
  });

  it("lets an explicit quorum override the org default", async () => {
    const captured: { inserted?: Record<string, unknown> } = {};
    const service = build({
      rule: { numerator: 1, denominator: 2 },
      db: dbSteps(
        [[], [row()], [{ mandateYear: null, poleName: null, documentCount: 0 }]],
        captured,
      ),
    });
    await service.create(ORG, {
      kind: "AGE",
      heldOn: "2027-03-12",
      quorumNumerator: 2,
      quorumDenominator: 3,
    });
    expect(captured.inserted).toMatchObject({ quorumNumerator: 2, quorumDenominator: 3 });
  });

  /**
   * The regression test for the old `toDto(row, null, 0)`, which hardcoded both
   * fields on every write path. Any page built off the create response rendered
   * a meeting with no term and no documents until the next refetch.
   */
  it("returns the real mandate year and document count, not placeholders", async () => {
    const service = build({
      db: dbSteps([
        [{ id: "m1", year: "2026-2027", passation: null }],
        [row()],
        [{ mandateYear: "2026-2027", poleName: null, documentCount: 3 }],
      ]),
    });
    const created = await service.create(ORG, { kind: "AGO", heldOn: "2027-03-12" });
    expect(created.mandateYear).toBe("2026-2027");
    expect(created.documentCount).toBe(3);
  });

  describe("pôle", () => {
    it("refuses a pôle on a meeting that is not a pôle meeting, before any query", async () => {
      const service = build({ db: inertDb });
      await expect(
        service.create(ORG, { kind: "AGO", heldOn: "2027-03-12", poleId: "p1" }),
      ).rejects.toThrow(BadRequestException);
    });

    it("refuses a pôle meeting that names no pôle, before any query", async () => {
      const service = build({ db: inertDb });
      await expect(service.create(ORG, { kind: "POLE", heldOn: "2027-03-12" })).rejects.toThrow(
        BadRequestException,
      );
    });

    it("refuses a pôle belonging to another organization", async () => {
      const service = build({ db: dbSteps([[]]) }); // assertPole finds nothing
      await expect(
        service.create(ORG, { kind: "POLE", heldOn: "2027-03-12", poleId: "p-other" }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});

describe("AcAssembliesService.update", () => {
  /**
   * Attendance rows carry a denormalised mandate_year. Moving the meeting to
   * another term would leave every line disagreeing with it, and the composite
   * FK cannot catch that: it validates the line against org_memberships, not
   * against the assembly.
   */
  it("refuses to change the mandate while a feuille de présence exists", async () => {
    const service = build({
      db: dbSteps([
        [row({ mandateId: "m1" })], // require
        [{ id: "line-1" }], // an attendance line exists
      ]),
    });
    await expect(service.update("a1", { mandateId: "m2" }, ORG)).rejects.toThrow(
      BadRequestException,
    );
  });

  it("allows the mandate change when no attendance was recorded", async () => {
    const service = build({
      db: dbSteps([
        [row({ mandateId: "m1" })],
        [], // no attendance lines
        [row({ mandateId: "m2" })],
        [{ mandateYear: "2027-2028", poleName: null, documentCount: 0 }],
      ]),
    });
    const updated = await service.update("a1", { mandateId: "m2" }, ORG);
    expect(updated.mandateYear).toBe("2027-2028");
  });

  it("refuses half a quorum rule", async () => {
    const service = build({ db: dbSteps([[row()]]) });
    await expect(service.update("a1", { quorumNumerator: 1 }, ORG)).rejects.toThrow(
      BadRequestException,
    );
  });

  it("refuses a quorum larger than the whole effectif", async () => {
    const service = build({ db: dbSteps([[row()]]) });
    await expect(
      service.update("a1", { quorumNumerator: 3, quorumDenominator: 2 }, ORG),
    ).rejects.toThrow(BadRequestException);
  });
});

describe("AcAssembliesService.require", () => {
  it("404s a meeting belonging to another org rather than leaking that it exists", async () => {
    const service = build({ db: dbSteps([[row({ orgId: "org-other" })]]) });
    await expect(service.require("a1", ORG)).rejects.toThrow(NotFoundException);
  });

  it("404s a meeting that does not exist", async () => {
    const service = build({ db: dbSteps([[]]) });
    await expect(service.require("a1", ORG)).rejects.toThrow(NotFoundException);
  });
});
