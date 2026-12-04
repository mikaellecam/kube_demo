import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BadRequestException } from "@nestjs/common";
import { addDays, toIsoDate } from "@common/auth/charter-access";
import type { Database } from "@common/database/database.module";
import { MandateService } from "@common/mandate/mandate.service";
import { AcMandatesService } from "./ac-mandates.service";
import type { CreateAcMandateDto } from "../dto/ac-mandate.dto";

/** A database that must never be reached, proving a check refused first. */
const inertDb = new Proxy(
  {},
  {
    get() {
      throw new Error("database must not be touched");
    },
  },
) as Database;

const build = () => new AcMandatesService(inertDb, new MandateService());

const dto = (over: Partial<CreateAcMandateDto> = {}): CreateAcMandateDto => ({
  mandateYear: "2026-2027",
  presidentName: "Alice Martin",
  treasurerName: "Bob Durand",
  ...over,
});

describe("AcMandatesService.create, officer requirement", () => {
  it("refuses a mandate with no president", async () => {
    await expect(
      build().create("org-1", dto({ presidentName: undefined }), "user-1"),
    ).rejects.toThrow(BadRequestException);
  });

  it("refuses a mandate with no treasurer", async () => {
    await expect(
      build().create("org-1", dto({ treasurerName: undefined }), "user-1"),
    ).rejects.toThrow(BadRequestException);
  });

  it("refuses a name that is only whitespace", async () => {
    await expect(build().create("org-1", dto({ presidentName: "   " }), "user-1")).rejects.toThrow(
      BadRequestException,
    );
  });

  it("names the role it is missing, so the message is actionable", async () => {
    await expect(
      build().create("org-1", dto({ treasurerName: undefined }), "user-1"),
    ).rejects.toThrow(/trésorier/);
  });

  it("refuses before touching the database at all", async () => {
    // The inert double throws on any access, so reaching it would surface as
    // "database must not be touched" rather than the refusal.
    await expect(
      build().create("org-1", dto({ presidentName: undefined }), "user-1"),
    ).rejects.toThrow(/Indique le président/);
  });

  it("accepts an officer identified by a roster link instead of a name", async () => {
    // Gets past the officer checks and dies on the inert database, which is the
    // proof it got past them.
    await expect(
      build().create(
        "org-1",
        dto({
          presidentName: undefined,
          presidentMembershipId: "11111111-1111-1111-1111-111111111111",
        }),
        "user-1",
      ),
    ).rejects.toThrow("database must not be touched");
  });

  it("refuses two years that do not follow each other", async () => {
    await expect(
      build().create("org-1", dto({ mandateYear: "2026-2028" }), "user-1"),
    ).rejects.toThrow(/doivent se suivre/);
  });

  it("refuses a malformed year, before the officer checks", async () => {
    await expect(build().create("org-1", dto({ mandateYear: "2026" }), "user-1")).rejects.toThrow(
      /Format attendu/,
    );
  });
});

/**
 * A passation date is a PLAN until the day arrives. Stamping a future date would
 * fire the charter's re-signature trigger months early, and would do it again
 * every year as each new mandate carries its own future handover date.
 */
describe("AcMandatesService, passation is a plan until it arrives", () => {
  const service = () =>
    build() as unknown as {
      stampFor(date: string | undefined, existing: Date | null): Date | null;
    };
  // Calendar days in EUROPE/PARIS, the same basis `stampFor` compares against.
  // Computing them with toISOString() instead reads the UTC day, and between
  // 22:00 UTC and midnight (23:00 in winter) Paris is already on the next day,
  // so UTC "tomorrow" IS Paris "today" and the future-date cases stamp. That is
  // a real CI failure, not a hypothetical one.
  const today = () => toIsoDate(new Date());
  const shift = (days: number) => addDays(today(), days);

  it("does not stamp a handover planned for the future", () => {
    expect(service().stampFor(shift(180), null)).toBeNull();
  });

  it("does not stamp one planned for tomorrow either", () => {
    expect(service().stampFor(shift(1), null)).toBeNull();
  });

  it("stamps a handover that happened today", () => {
    expect(service().stampFor(today(), null)).toBeInstanceOf(Date);
  });

  it("stamps one entered months late, dated in the past", () => {
    expect(service().stampFor(shift(-180), null)).toBeInstanceOf(Date);
  });

  it("stamps at the moment we were told, not at the date itself", () => {
    // The trap this rule exists to avoid: a May handover entered in November
    // must still buy a full grace window, not one that expired in June.
    const stamped = service().stampFor(shift(-180), null);
    expect(stamped!.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it("never moves an existing stamp, so a correction is not news", () => {
    const original = new Date("2026-05-20T10:00:00Z");
    expect(service().stampFor(shift(-1), original)).toBe(original);
    expect(service().stampFor(shift(180), original)).toBe(original);
  });

  it("stamps nothing when there is no date", () => {
    expect(service().stampFor(undefined, null)).toBeNull();
  });
});

/**
 * The officer columns kept in step with the role assignments.
 *
 * Two properties, and both are the kind that fail silently. Syncing to
 * `pickCurrent` instead of the membership's OWN year would let somebody tidying
 * up a two-year-old roster replace the sitting président, and `toDto` ignores
 * `presidentName` whenever the id is set, so not even the free-text fallback
 * would mask it. Emptying an officer would leave the mandate in a state its own
 * PATCH endpoint refuses, during a charter block, which is when that endpoint
 * matters most.
 */
describe("AcMandatesService.syncOfficer", () => {
  type Row = {
    id: string;
    mandateYear: string;
    presidentName: string | null;
    treasurerName: string | null;
  };

  function build(rows: Row[]) {
    const written: Record<string, unknown>[] = [];
    const chain = {
      select: () => chain,
      from: () => chain,
      where: () => chain,
      limit: () => Promise.resolve(rows),
      update: () => chain,
      set: (patch: Record<string, unknown>) => {
        written.push(patch);
        return chain;
      },
    };
    const db = chain as unknown as Database;
    return { service: new AcMandatesService(db, new MandateService()), written };
  }

  it("writes nothing when the membership's year has no mandate row", async () => {
    // A roster may exist for a year nobody has recorded a term for. That is not
    // an error and must not be one: refusing here would block a role assignment
    // for a reason the person cannot act on.
    const { service, written } = build([]);
    await service.syncOfficer("org-1", "2019-2020", "PRESIDENT", "mem-1", null);
    expect(written).toHaveLength(0);
  });

  it("stamps the linked membership on assignment", async () => {
    const { service, written } = build([
      { id: "m-1", mandateYear: "2026-2027", presidentName: "Ancien", treasurerName: "T" },
    ]);
    await service.syncOfficer("org-1", "2026-2027", "PRESIDENT", "mem-1", null);
    expect(written[0].presidentMembershipId).toBe("mem-1");
  });

  it("touches only the officer it was asked about", async () => {
    const { service, written } = build([
      { id: "m-1", mandateYear: "2026-2027", presidentName: "P", treasurerName: "T" },
    ]);
    await service.syncOfficer("org-1", "2026-2027", "TREASURER", "mem-2", null);
    expect(written[0].treasurerMembershipId).toBe("mem-2");
    expect(written[0]).not.toHaveProperty("presidentMembershipId");
  });

  it("never leaves an officer empty: the name takes over from the link", async () => {
    const { service, written } = build([
      { id: "m-1", mandateYear: "2026-2027", presidentName: null, treasurerName: "T" },
    ]);
    await service.syncOfficer("org-1", "2026-2027", "PRESIDENT", null, "Alice Martin");
    expect(written[0].presidentMembershipId).toBeNull();
    expect(written[0].presidentName).toBe("Alice Martin");
  });

  it("falls back to whatever name the row already had, then to a placeholder", async () => {
    const kept = build([
      { id: "m-1", mandateYear: "2026-2027", presidentName: "Déjà là", treasurerName: "T" },
    ]);
    await kept.service.syncOfficer("org-1", "2026-2027", "PRESIDENT", null, "   ");
    expect(kept.written[0].presidentName).toBe("Déjà là");

    const bare = build([
      { id: "m-1", mandateYear: "2026-2027", presidentName: null, treasurerName: "T" },
    ]);
    await bare.service.syncOfficer("org-1", "2026-2027", "PRESIDENT", null, null);
    expect(bare.written[0].presidentName).toBe("Non renseigné");
  });
});

/**
 * Clearing a handover date must undo everything it started, including the roster
 * batch it unlocked. Without the reset, the batch's own condition (date arrived
 * AND not yet carried) could never be true again for that mandate and no screen
 * anywhere could clear it: the same shape as the archive lockout that migration
 * 0081 exists to fix.
 */
describe("AcMandatesService.update, clearing a passation date", () => {
  it("clears the roster batch stamp alongside the charter trigger", () => {
    const src = readFileSync(join(__dirname, "ac-mandates.service.ts"), "utf8");
    const branch = src.slice(src.indexOf("if (!dto.passationDate)"), src.indexOf("} else {"));
    expect(branch).toContain("patch.passationRecordedAt = null");
    expect(branch).toContain("patch.rosterCarriedAt = null");
  });
});
