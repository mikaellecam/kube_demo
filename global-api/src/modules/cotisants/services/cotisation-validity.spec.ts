import { describe, expect, it } from "vitest";
import type { EventEmitter2 } from "@nestjs/event-emitter";
import type { Database } from "@common/database/database.module";
import type { StudentResolverService } from "@modules/students/services/student-resolver.service";
import type { CotisationBatchesService } from "@modules/treasury/transactions/services/cotisation-batches.service";
import { MandateService } from "@common/mandate/mandate.service";
import type { Cotisant } from "../entities/cotisant.schema";
import { CotisantsService } from "./cotisants.service";

/**
 * Article 60 of the statuts. `cardStatus` is the only entitlement check (card,
 * scan, partner offers, cotisants-only events), so a wrong end date here is a
 * wrong card everywhere. GENERAL-95: every demi used to show 30 June.
 */
type Row = Pick<Cotisant, "mandateYear" | "paidAt" | "cotisationType">;

const FULL: Row = {
  mandateYear: "2026-2027",
  paidAt: new Date(2026, 8, 5),
  cotisationType: "FULL",
};
const DEMI_IMPAIR: Row = { ...FULL, cotisationType: "DEMI" };
const DEMI_PAIR: Row = { ...DEMI_IMPAIR, paidAt: new Date(2027, 0, 12) };

function cardStatusOn(row: Row | null, now: Date) {
  const service = new CotisantsService(
    {} as Database,
    {} as StudentResolverService,
    {} as EventEmitter2,
    {} as CotisationBatchesService,
    new MandateService(),
  );
  const asked: string[] = [];
  service.findByStudentAndMandate = (_id, mandateYear) => {
    asked.push(mandateYear);
    return Promise.resolve(row?.mandateYear === mandateYear ? (row as Cotisant) : null);
  };
  return service.cardStatus("s1", now).then((s) => ({ ...s, asked }));
}

describe("CotisantsService.cardStatus (Article 60)", () => {
  it("runs a full cotisation to 31 August, through the summer", async () => {
    expect(await cardStatusOn(FULL, new Date(2027, 6, 15))).toMatchObject({
      isCotisant: true,
      expiresAt: "2027-08-31",
    });
  });

  it("ends a first-semester demi on 1 March, inclusive", async () => {
    expect(await cardStatusOn(DEMI_IMPAIR, new Date(2026, 9, 1))).toMatchObject({
      isCotisant: true,
      expiresAt: "2027-03-01",
    });
    expect((await cardStatusOn(DEMI_IMPAIR, new Date(2027, 2, 1, 20))).isCotisant).toBe(true);
    expect(await cardStatusOn(DEMI_IMPAIR, new Date(2027, 2, 2))).toMatchObject({
      isCotisant: false,
      expiresAt: null,
    });
  });

  it("runs a demi paid from 31 December on to 31 August", async () => {
    expect(await cardStatusOn(DEMI_PAIR, new Date(2027, 4, 1))).toMatchObject({
      isCotisant: true,
      expiresAt: "2027-08-31",
    });
    const nye = { ...DEMI_IMPAIR, paidAt: new Date(2026, 11, 31, 10) };
    expect((await cardStatusOn(nye, new Date(2027, 2, 15))).expiresAt).toBe("2027-08-31");
  });

  it("treats a demi paid in August for the coming year as the odd semester", async () => {
    const early = { ...DEMI_IMPAIR, paidAt: new Date(2026, 7, 28) };
    expect((await cardStatusOn(early, new Date(2026, 8, 1))).expiresAt).toBe("2027-03-01");
  });

  it("does not open next year's cotisation before 1 September", async () => {
    const { isCotisant, asked } = await cardStatusOn(
      { ...FULL, paidAt: new Date(2027, 7, 20), mandateYear: "2027-2028" },
      new Date(2027, 7, 25),
    );
    expect(asked).toEqual(["2026-2027"]);
    expect(isCotisant).toBe(false);
  });

  it("holds a pre-column NULL type to the full window", async () => {
    const legacy = { ...FULL, cotisationType: null };
    expect((await cardStatusOn(legacy, new Date(2027, 4, 1))).expiresAt).toBe("2027-08-31");
  });
});
