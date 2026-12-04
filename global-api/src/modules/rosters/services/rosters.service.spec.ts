import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { Database } from "@common/database/database.module";
import type { MandateService } from "@common/mandate/mandate.service";
import type { AcMandatesService } from "@modules/organizations/services/ac-mandates.service";
import type { OrgMembershipsService } from "@modules/memberships/services/org-memberships.service";
import { RostersService } from "./rosters.service";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const STUDENT_ID = "33333333-3333-4333-8333-333333333333";

const studentRow = {
  id: STUDENT_ID,
  userId: null,
  firstName: "Jean",
  lastName: "Dupont",
  schoolEmail: "jean.dupont@insa-hdf.fr",
  bdeEmail: null,
  filiereId: null,
  promotion: "2A",
};

const membershipRow = {
  id: "m-1",
  studentId: STUDENT_ID,
  orgId: ORG_A,
  mandateYear: "2026-2027",
  roleInOrg: null,
  createdAt: new Date(),
  archivedAt: null,
};

const rosterJoinRow = {
  membership: membershipRow,
  student: studentRow,
  // Computed by `hasLiveIdentitySql`: has this person any live login? A roster
  // add is link-only, so a freshly linked ghost has none.
  studentIsClaimed: false,
  cotisationId: null,
  paidAt: null,
  paymentMethod: null,
};

/**
 * Minimal awaitable drizzle chain: every select() pops the next result off
 * the queue; all builder methods return the chain itself.
 */
function makeDb(resultQueue: unknown[][]) {
  const makeChain = (result: unknown[]) => {
    const chain: Record<string, unknown> = {};
    for (const m of ["from", "where", "limit", "innerJoin", "leftJoin", "orderBy"]) {
      chain[m] = () => chain;
    }
    chain.then = (onFulfilled: (rows: unknown[]) => unknown) =>
      Promise.resolve(result).then(onFulfilled);
    return chain;
  };
  return {
    select: vi.fn(() => makeChain(resultQueue.shift() ?? [])),
  } as unknown as Database;
}

function makeService(resultQueue: unknown[][], hasMandate = true) {
  const memberships = {
    create: vi.fn().mockResolvedValue(membershipRow),
    update: vi.fn().mockResolvedValue(membershipRow),
    archive: vi.fn().mockResolvedValue(membershipRow),
    duplicateMandate: vi.fn().mockResolvedValue({ created: 2 }),
  };
  const mandate = {
    currentAcMandate: vi.fn().mockReturnValue("2026-2027"),
    currentBdeMandate: vi.fn().mockReturnValue("2026-2027"),
  };
  // A recorded term by default; the cases that care override it.
  const mandates = {
    latestFor: vi.fn().mockResolvedValue(hasMandate ? { id: "m-1" } : null),
  };
  const service = new RostersService(
    makeDb(resultQueue),
    memberships as unknown as OrgMembershipsService,
    mandate as unknown as MandateService,
    mandates as unknown as AcMandatesService,
  );
  return { service, memberships, mandates };
}

describe("RostersService.create — link-only (V3.1 D1)", () => {
  it("rejects when the student does not exist, without creating anything", async () => {
    const { service, memberships } = makeService([[]]);
    await expect(
      service.create(ORG_A, { studentId: STUDENT_ID, mandateYear: "2026-2027" }, "bdi-1"),
    ).rejects.toThrow(BadRequestException);
    expect(memberships.create).not.toHaveBeenCalled();
  });

  it("links an existing student and creates the membership", async () => {
    const { service, memberships } = makeService([[{ id: STUDENT_ID }], [rosterJoinRow]]);
    const row = await service.create(
      ORG_A,
      { studentId: STUDENT_ID, mandateYear: "2026-2027", roleInOrg: "président" },
      "bdi-1",
    );
    expect(memberships.create).toHaveBeenCalledWith({
      studentId: STUDENT_ID,
      orgId: ORG_A,
      mandateYear: "2026-2027",
      roleInOrg: "président",
      createdBy: "bdi-1",
    });
    expect(row.student.id).toBe(STUDENT_ID);
    expect(row.student.isClaimed).toBe(false);
  });
});

describe("RostersService scope enforcement", () => {
  it("findById throws Forbidden when the row belongs to another org", async () => {
    const { service } = makeService([[{ ...membershipRow, orgId: ORG_B }]]);
    await expect(service.findById("m-1", ORG_A)).rejects.toThrow(ForbiddenException);
  });

  it("findById throws NotFound for a missing row", async () => {
    const { service } = makeService([[]]);
    await expect(service.findById("m-404", ORG_A)).rejects.toThrow(NotFoundException);
  });

  it("update is blocked by scope before touching the membership", async () => {
    const { service, memberships } = makeService([[{ ...membershipRow, orgId: ORG_B }]]);
    await expect(service.update("m-1", { roleInOrg: "secrétaire" }, ORG_A)).rejects.toThrow(
      ForbiddenException,
    );
    expect(memberships.update).not.toHaveBeenCalled();
  });

  it("update forwards only membership fields", async () => {
    const { service, memberships } = makeService([[membershipRow], [rosterJoinRow]]);
    await service.update("m-1", { roleInOrg: "secrétaire", mandateYear: "2026-2027" }, ORG_A);
    expect(memberships.update).toHaveBeenCalledWith("m-1", {
      roleInOrg: "secrétaire",
      mandateYear: "2026-2027",
    });
  });

  it("archive is blocked by scope", async () => {
    const { service, memberships } = makeService([[{ ...membershipRow, orgId: ORG_B }]]);
    await expect(service.archive("m-1", ORG_A)).rejects.toThrow(ForbiddenException);
    expect(memberships.archive).not.toHaveBeenCalled();
  });

  it("archive within scope delegates to memberships", async () => {
    const { service, memberships } = makeService([[membershipRow]]);
    await service.archive("m-1", ORG_A);
    expect(memberships.archive).toHaveBeenCalledWith("m-1", null);
  });
});

describe("RostersService.create — a term must exist first", () => {
  it("refuses to file a member when the org has recorded no mandate", async () => {
    // `org_memberships.mandate_year` is NOT NULL, so a member always lands in
    // SOME year. With no recorded term the only source is the clock, which
    // rolls over in August while A&C teams change in mid-May: a rentrée roster
    // built in June would file everybody under the term that just ended, and
    // `ac_member_roles` is keyed on the year, so the organigramme follows.
    const { service, memberships } = makeService([[{ id: "student-1" }]], false);
    await expect(
      service.create("org-1", { studentId: "student-1", mandateYear: "2026-2027" }, "user-1"),
    ).rejects.toMatchObject({ response: { code: "ORG_MANDATE_REQUIRED" } });
    expect(memberships.create).not.toHaveBeenCalled();
  });

  it("refuses before touching the student lookup, so the order cannot drift", async () => {
    // The gate is about the ORG, not the student: checking it second would
    // report a missing student to an org whose real problem is a missing term.
    const { service } = makeService([], false);
    await expect(
      service.create("org-1", { studentId: "nobody", mandateYear: "2026-2027" }, "user-1"),
    ).rejects.toMatchObject({ response: { code: "ORG_MANDATE_REQUIRED" } });
  });
});
