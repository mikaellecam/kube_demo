import { describe, expect, it } from "vitest";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { EventEmitter2 } from "@nestjs/event-emitter";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import type { Database } from "@common/database/database.module";
import type { StudentResolverService } from "@modules/students/services/student-resolver.service";
import type { CotisationBatchesService } from "@modules/treasury/transactions/services/cotisation-batches.service";
import { MandateService } from "@common/mandate/mandate.service";
import type { CreateCotisantDto } from "../dto/cotisant.dto";
import { CotisantsService } from "./cotisants.service";

/**
 * `paymentPeriod` decides two things a cotisation cannot be created without:
 * the day the money moved, and the mandate it therefore buys. The second is the
 * entitlement column `cardStatus` reads, so a wrong year is a valid BDE card
 * for a year nobody paid for. It used to be typed by hand next to the payment
 * and free to contradict it.
 */
function user(over: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    sub: "u1",
    email: "u1@bde-insa-hdf.com",
    name: "Test",
    groups: [],
    group: AuthGroup.BDE_STAFF,
    orgId: null,
    isRoleAccount: false,
    fullAccess: false,
    grants: [],
    ...over,
  } as AuthenticatedUser;
}

const STAND = user();
const TREASURER = user({ grants: [{ module: "treasury", level: GrantLevel.WRITE }] });

/** The archived row a correction re-records, as `correctedPeriod` reads it. */
const ORIGINAL = {
  paidAt: new Date("2026-03-02T12:00:00Z"),
  // Deliberately NOT what the date implies: rows created while the year was a
  // free-text field can carry anything, and a correction must not silently
  // re-issue the card for a different year.
  mandateYear: "2026-2027",
  archivedAt: new Date("2026-09-20T10:00:00Z"),
  studentId: "s1",
};

function setup(opts: { original?: typeof ORIGINAL | null } = {}) {
  const rows = opts.original === undefined ? [ORIGINAL] : opts.original ? [opts.original] : [];
  let selects = 0;
  const chain: Record<string, unknown> = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    // First select is the original, the second is the "already corrected?"
    // probe, which must come back empty for the correction to be allowed.
    limit: () => Promise.resolve(selects++ === 0 ? rows : []),
  };
  const service = new CotisantsService(
    chain as unknown as Database,
    {} as StudentResolverService,
    {} as EventEmitter2,
    {} as CotisationBatchesService,
    new MandateService(),
  );
  const period = (dto: Partial<CreateCotisantDto>, actor: AuthenticatedUser = STAND) =>
    service["paymentPeriod"](dto as CreateCotisantDto, "s1", actor) as Promise<{
      paidAt: Date;
      mandateYear: string;
    }>;
  return { period };
}

describe("the day a cotisation was paid, and the mandate it buys", () => {
  it("records today with today's mandate when no date is given", async () => {
    const { period } = setup();
    const r = await period({});
    expect(Date.now() - r.paidAt.getTime()).toBeLessThan(5_000);
    expect(r.mandateYear).toBe(new MandateService().currentBdeMandate());
  });

  it("derives the year from the day the treasurer states, not from today", async () => {
    const { period } = setup();
    const r = await period({ paidOn: "2026-03-02" }, TREASURER);
    expect(r.mandateYear).toBe("2025-2026");
  });

  it.each([
    // The cutover is August, matching MandateService and /api/me. A payment on
    // the 31st of July still belongs to the mandate that is ending.
    ["2026-07-31", "2025-2026"],
    ["2026-08-01", "2026-2027"],
    ["2026-09-15", "2026-2027"],
  ])("puts a payment on %s in mandate %s", async (paidOn, expected) => {
    const { period } = setup();
    expect((await period({ paidOn }, TREASURER)).mandateYear).toBe(expected);
  });

  it("keeps the stated day as the Paris calendar day, whatever the offset", async () => {
    const { period } = setup();
    const { paidAt } = await period({ paidOn: "2026-09-15" }, TREASURER);
    // Noon UTC: 14h in Paris in summer, 13h in winter, so the batch is keyed on
    // the day that was typed either way.
    expect(paidAt.toISOString()).toBe("2026-09-15T12:00:00.000Z");
  });

  it("refuses a back-date from the stand, which has no business choosing it", async () => {
    // The day picks the compta batch, the ledger line's date and the
    // entitlement. Open to every BDE login it would be a write into closed
    // accounts.
    const { period } = setup();
    await expect(period({ paidOn: "2026-03-02" }, STAND)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it("refuses a future or impossible day even from the treasurer", async () => {
    const { period } = setup();
    await expect(period({ paidOn: "2999-01-01" }, TREASURER)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(period({ paidOn: "2026-13-45" }, TREASURER)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("makes a correction inherit BOTH from the row it replaces", async () => {
    // Not re-derived: the original's year wins even where it disagrees with its
    // own date, because a correction must land on the same entitlement.
    const { period } = setup();
    const r = await period({ correctsId: "c-old" }, TREASURER);
    expect(r.paidAt).toEqual(ORIGINAL.paidAt);
    expect(r.mandateYear).toBe("2026-2027");
  });

  it("ignores a stated day on a correction rather than letting it move", async () => {
    const { period } = setup();
    const r = await period({ correctsId: "c-old", paidOn: "2026-09-15" }, TREASURER);
    expect(r.paidAt).toEqual(ORIGINAL.paidAt);
  });
});
