import { describe, expect, it } from "vitest";
import { BadRequestException } from "@nestjs/common";
import type { Database } from "@common/database/database.module";
import type { RosterRowDto, RostersService } from "@modules/rosters/services/rosters.service";
import { AcAttendanceService } from "./ac-attendance.service";
import type { AcAssembliesService } from "./ac-assemblies.service";

const ORG = "org-1";
const ASSEMBLY = "assembly-1";

type Line = {
  membershipId: string;
  status: "PRESENT" | "ABSENT" | "EXCUSE";
  representedByMembershipId: string | null;
};

const member = (id: string, lastName: string): RosterRowDto =>
  ({
    id,
    orgId: ORG,
    mandateYear: "2026-2027",
    roleInOrg: null,
    createdAt: new Date(0),
    archivedAt: null,
    student: {
      id: `student-${id}`,
      firstName: "A",
      lastName,
      schoolEmail: null,
      personalEmail: null,
      bdeEmail: null,
      filiereId: null,
      promotion: null,
      isClaimed: true,
    },
    cotisationStatus: { found: false, paidAt: null, paymentMethod: null },
  }) as RosterRowDto;

/**
 * Every select this service issues targets `ac_assembly_attendance` and is
 * terminated by `where()`, so one configured row set answers all of them. A
 * query shaped differently fails loudly rather than silently returning nothing.
 */
const dbWith = (lines: Line[], captured?: { inserted?: Line[]; deleted?: boolean }): Database => {
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => Promise.resolve(lines),
    transaction: async (cb: (tx: unknown) => Promise<void>) => {
      const tx = {
        delete: () => ({
          where: () => {
            if (captured) captured.deleted = true;
            return Promise.resolve();
          },
        }),
        insert: () => ({
          values: (rows: Line[]) => {
            if (captured) captured.inserted = rows;
            return Promise.resolve();
          },
        }),
      };
      await cb(tx);
    },
  };
  return chain as unknown as Database;
};

/** A db that must never be reached, proving a check rejected before any query. */
const inertDb = new Proxy(
  {},
  {
    get() {
      throw new Error("database must not be touched");
    },
  },
) as Database;

const build = (opts: {
  db?: Database;
  live?: RosterRowDto[];
  departed?: RosterRowDto[];
  quorum?: { numerator: number | null; denominator: number | null };
  assemblyOrgId?: string;
}) => {
  const assemblies = {
    require: () =>
      Promise.resolve({
        id: ASSEMBLY,
        orgId: opts.assemblyOrgId ?? ORG,
        quorumNumerator: opts.quorum?.numerator ?? null,
        quorumDenominator: opts.quorum?.denominator ?? null,
        mandateId: "mandate-1",
      }),
    mandateYearOf: () => Promise.resolve("2026-2027"),
  } as unknown as AcAssembliesService;

  const rosters = {
    list: () => Promise.resolve(opts.live ?? []),
    listByIds: (ids: string[]) =>
      Promise.resolve((opts.departed ?? []).filter((d) => ids.includes(d.id))),
  } as unknown as RostersService;

  return new AcAttendanceService(opts.db ?? dbWith([]), assemblies, rosters);
};

describe("AcAttendanceService.sheet", () => {
  it("lists every live member, unrecorded ones with a null status", async () => {
    const service = build({ live: [member("m1", "Bernard"), member("m2", "Alard")] });
    const sheet = await service.sheet(ASSEMBLY, ORG);
    expect(sheet.rows.map((r) => r.lastName)).toEqual(["Alard", "Bernard"]);
    expect(sheet.rows.every((r) => r.status === null)).toBe(true);
    expect(sheet.recordedCount).toBe(0);
  });

  /**
   * The regression test for the whole archived-membership design. Re-deriving
   * the sheet from the live roster alone would drop this person, shrink the
   * denominator from 3 to 2 and silently make a past assembly quorate.
   */
  it("keeps a member archived after the meeting on the sheet, and in the electorate", async () => {
    const gone = { ...member("m3", "Zamir"), archivedAt: new Date() };
    const service = build({
      db: dbWith([{ membershipId: "m3", status: "PRESENT", representedByMembershipId: null }]),
      live: [member("m1", "Alard"), member("m2", "Bernard")],
      departed: [gone],
      quorum: { numerator: 1, denominator: 2 },
    });

    const sheet = await service.sheet(ASSEMBLY, ORG);
    expect(sheet.rows).toHaveLength(3);
    expect(sheet.rows.find((r) => r.membershipId === "m3")?.archived).toBe(true);
    expect(sheet.quorum?.electorate).toBe(3);
    // 1 présent out of 3 needs 2, so this must NOT read as quorate.
    expect(sheet.quorum?.met).toBe(false);
  });

  it("marks live members as not archived", async () => {
    const service = build({ live: [member("m1", "Alard")] });
    const sheet = await service.sheet(ASSEMBLY, ORG);
    expect(sheet.rows[0].archived).toBe(false);
  });

  it("resolves the name of the member holding a pouvoir", async () => {
    const service = build({
      db: dbWith([{ membershipId: "m2", status: "ABSENT", representedByMembershipId: "m1" }]),
      live: [member("m1", "Alard"), member("m2", "Bernard")],
    });
    const sheet = await service.sheet(ASSEMBLY, ORG);
    expect(sheet.rows.find((r) => r.membershipId === "m2")?.representedByName).toBe("A Alard");
  });

  describe("quorum", () => {
    it("counts a pouvoir held by someone who is présent", async () => {
      const service = build({
        db: dbWith([
          { membershipId: "m1", status: "PRESENT", representedByMembershipId: null },
          { membershipId: "m2", status: "ABSENT", representedByMembershipId: "m1" },
        ]),
        live: [member("m1", "Alard"), member("m2", "Bernard")],
        quorum: { numerator: 1, denominator: 1 },
      });
      const sheet = await service.sheet(ASSEMBLY, ORG);
      expect(sheet.quorum?.represented).toBe(1);
      expect(sheet.quorum?.counted).toBe(2);
      expect(sheet.quorum?.met).toBe(true);
    });

    /**
     * A pouvoir given to somebody who did not turn up is void. Counting it would
     * inflate a figure used to declare an assembly valid.
     */
    it("does not count a pouvoir held by another absentee", async () => {
      const service = build({
        db: dbWith([
          { membershipId: "m1", status: "ABSENT", representedByMembershipId: null },
          { membershipId: "m2", status: "ABSENT", representedByMembershipId: "m1" },
        ]),
        live: [member("m1", "Alard"), member("m2", "Bernard")],
        quorum: { numerator: 1, denominator: 1 },
      });
      const sheet = await service.sheet(ASSEMBLY, ORG);
      expect(sheet.quorum?.represented).toBe(0);
      expect(sheet.quorum?.counted).toBe(0);
      expect(sheet.quorum?.met).toBe(false);
    });

    it("is null when the meeting carries no rule", async () => {
      const service = build({ live: [member("m1", "Alard")] });
      expect((await service.sheet(ASSEMBLY, ORG)).quorum).toBeNull();
    });
  });
});

describe("AcAttendanceService.record", () => {
  /** Input shape, so the proxy is `undefined` when absent, as the DTO declares. */
  const line = (membershipId: string, status: Line["status"], proxy?: string) => ({
    membershipId,
    status,
    representedByMembershipId: proxy,
  });

  it("writes the whole sheet in one transaction, clearing what was not sent", async () => {
    const captured: { inserted?: Line[]; deleted?: boolean } = {};
    const service = build({
      db: dbWith([], captured),
      live: [member("m1", "Alard"), member("m2", "Bernard")],
    });
    await service.record(ASSEMBLY, { lines: [line("m1", "PRESENT")] }, ORG, "user-1");
    expect(captured.deleted).toBe(true);
    expect(captured.inserted).toHaveLength(1);
    expect(captured.inserted?.[0]).toMatchObject({ membershipId: "m1", status: "PRESENT" });
  });

  it("stamps the meeting's mandate year, not the current one, on every line", async () => {
    const captured: { inserted?: Line[] } = {};
    const service = build({ db: dbWith([], captured), live: [member("m1", "Alard")] });
    await service.record(ASSEMBLY, { lines: [line("m1", "PRESENT")] }, ORG, "user-1");
    expect(captured.inserted?.[0]).toMatchObject({ mandateYear: "2026-2027", orgId: ORG });
  });

  it("refuses a member who is not on the sheet, which is the cross-org write", async () => {
    const service = build({ live: [member("m1", "Alard")] });
    await expect(
      service.record(ASSEMBLY, { lines: [line("intruder", "PRESENT")] }, ORG, "user-1"),
    ).rejects.toThrow(BadRequestException);
  });

  it("refuses a member listed twice", async () => {
    const service = build({ live: [member("m1", "Alard")] });
    await expect(
      service.record(
        ASSEMBLY,
        { lines: [line("m1", "PRESENT"), line("m1", "ABSENT")] },
        ORG,
        "user-1",
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it("refuses a member representing themselves", async () => {
    const service = build({ live: [member("m1", "Alard")] });
    await expect(
      service.record(ASSEMBLY, { lines: [line("m1", "ABSENT", "m1")] }, ORG, "user-1"),
    ).rejects.toThrow(BadRequestException);
  });

  it("refuses a pouvoir on a member who is présent", async () => {
    const service = build({ live: [member("m1", "Alard"), member("m2", "Bernard")] });
    await expect(
      service.record(ASSEMBLY, { lines: [line("m1", "PRESENT", "m2")] }, ORG, "user-1"),
    ).rejects.toThrow(BadRequestException);
  });

  it("refuses a pouvoir given to somebody outside the effectif", async () => {
    const service = build({ live: [member("m1", "Alard")] });
    await expect(
      service.record(ASSEMBLY, { lines: [line("m1", "ABSENT", "outsider")] }, ORG, "user-1"),
    ).rejects.toThrow(BadRequestException);
  });

  it("refuses another org's assembly before touching the database", async () => {
    const assemblies = {
      require: () => {
        throw new BadRequestException("Réunion introuvable");
      },
    } as unknown as AcAssembliesService;
    const rosters = { list: () => Promise.resolve([]) } as unknown as RostersService;
    const service = new AcAttendanceService(inertDb, assemblies, rosters);
    await expect(service.record(ASSEMBLY, { lines: [] }, "other-org", "user-1")).rejects.toThrow(
      BadRequestException,
    );
  });
});
