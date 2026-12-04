import { describe, expect, it, vi } from "vitest";
import { TransactionsService } from "./transactions.service";
import { MandateService } from "@common/mandate/mandate.service";
import type { TransactionCashLegService } from "./transaction-cash-leg.service";
import type { Database } from "@common/database/database.module";
import type { FilesService } from "@common/files/files.service";
import type { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { bdeScope, orgScope } from "@modules/treasury/scope";

const UMBRELLA = "umbrella-1";

/**
 * Minimal Drizzle double: `summary` issues one select().from().where(), and
 * the where() resolves the aggregate row. A query shaped differently fails
 * loudly rather than silently returning nothing.
 */
const aggDb = (): Database => {
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => Promise.resolve([{ totalIncome: "0", totalExpense: "0", count: 0 }]),
  };
  return chain as unknown as Database;
};

function makeService() {
  const mandate = new MandateService();
  const mandateYearOn = vi.spyOn(mandate, "mandateYearOn");
  const exerciceYearOn = vi.spyOn(mandate, "exerciceYearOn");
  const service = new TransactionsService(
    aggDb(),
    {} as FilesService,
    { umbrellaOrgId: () => Promise.resolve(UMBRELLA) } as unknown as OrganizationsService,
    mandate,
    // These tests only exercise the read paths, which never reach the cash leg.
    {} as TransactionCashLegService,
  );
  return { service, mandate, mandateYearOn, exerciceYearOn };
}

/**
 * Which calendar a mandate means depends on whose books are being read.
 * Picking the wrong one is off by six months without ever looking wrong, which
 * is why the choice is pinned here rather than left to the caller.
 */
describe("TransactionsService mandate scoping", () => {
  it("reads the BDE's books on the mandate calendar", async () => {
    const { service, mandateYearOn, exerciceYearOn } = makeService();
    const summary = await service.summary({ currentMandate: true }, bdeScope(UMBRELLA));
    expect(mandateYearOn).toHaveBeenCalled();
    expect(exerciceYearOn).not.toHaveBeenCalled();
    expect(summary.mandateYear).toMatch(/^\d{4}-\d{4}$/);
  });

  it("reads an association's own books on its exercice comptable", async () => {
    const { service, mandateYearOn, exerciceYearOn } = makeService();
    const summary = await service.summary({ currentMandate: true }, orgScope("asso-9"));
    expect(exerciceYearOn).toHaveBeenCalled();
    expect(mandateYearOn).not.toHaveBeenCalled();
    expect(summary.mandateYear).toMatch(/^\d{4}-\d{4}$/);
  });

  it("leaves the period open, and says so, when no mandate is asked for", async () => {
    const { service, mandateYearOn, exerciceYearOn } = makeService();
    const summary = await service.summary({}, bdeScope(UMBRELLA));
    expect(mandateYearOn).not.toHaveBeenCalled();
    expect(exerciceYearOn).not.toHaveBeenCalled();
    expect(summary.mandateYear).toBeNull();
  });
});

/**
 * The resolved year must be the one whose window CONTAINS the date, on every
 * day of the year. The trap is the gap between the two notions of "current":
 * `currentBdeMandate` only rolls over in August, so between 15 February and
 * then it names a mandate whose window has already closed, and money entered in
 * that gap would fall into no period at all.
 */
describe("MandateService.mandateYearOn / exerciceYearOn", () => {
  const mandate = new MandateService();
  const iso = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  const days: Date[] = [];
  for (let month = 0; month < 12; month++) {
    for (const day of [1, 14, 15, 16, 28]) {
      days.push(new Date(2027, month, day));
    }
  }

  it.each(days.map((d) => [iso(d), d] as const))(
    "%s falls inside the mandate window it resolves to",
    (today, date) => {
      const { from, to } = mandate.mandateWindow(mandate.mandateYearOn(date));
      expect(today >= from && today <= to).toBe(true);
    },
  );

  it.each(days.map((d) => [iso(d), d] as const))(
    "%s falls inside the exercice window it resolves to",
    (today, date) => {
      const { from, to } = mandate.exerciceWindow(mandate.exerciceYearOn(date));
      expect(today >= from && today <= to).toBe(true);
    },
  );

  it("disagrees with the August cutover label between February and August", () => {
    const march = new Date(2027, 2, 10);
    // The label the rest of the platform administers under...
    expect(mandate.currentBdeMandate(march)).toBe("2026-2027");
    // ...whose window closed on 14 February, which is why money dated in March
    // belongs to the next one.
    expect(mandate.mandateWindow("2026-2027").to).toBe("2027-02-14");
    expect(mandate.mandateYearOn(march)).toBe("2027-2028");
  });
});

/**
 * A cotisation batch line is the live SUM of the cotisations pointing at its
 * batch, and the batch holds the single open slot for its (day, method).
 * Archiving it from the ledger left that batch open with its line invisible, so
 * every later cotisation for the day attached to a tombstone and its money
 * disappeared from the ledger, the Bilan and the contrôle without a word.
 * Production, 2026-09-21: 18 cotisations, 300 EUR.
 */
describe("archiving a generated ledger line", () => {
  const withRow = (row: Record<string, unknown>) => {
    const chain: Record<string, unknown> = {
      select: () => chain,
      from: () => chain,
      where: () => chain,
      limit: () => Promise.resolve([row]),
      transaction: () => Promise.resolve(row),
    };
    return new TransactionsService(
      chain as unknown as Database,
      {} as FilesService,
      { umbrellaOrgId: () => Promise.resolve(UMBRELLA) } as unknown as OrganizationsService,
      new MandateService(),
      {} as TransactionCashLegService,
    );
  };

  const line = (sourceType: string | null) => ({
    id: "t-1",
    ownerOrgId: UMBRELLA,
    sourceType,
    deletedAt: null,
  });

  it("refuses a cotisation batch line, naming the path that does work", async () => {
    const service = withRow(line("COTISATION_BATCH"));
    await expect(service.archive("t-1", bdeScope(UMBRELLA), "u-1")).rejects.toThrow(
      /registre des cotisants/,
    );
  });

  it("refuses a cotisation refund, which is the refund's one record tied to the cotisation", async () => {
    // 2026-10-07: the same refund also existed as a hand-typed line, and the
    // generated one was deleted. Right that time only because of the twin.
    const service = withRow(line("COTISATION_REFUND"));
    await expect(service.archive("t-1", bdeScope(UMBRELLA), "u-1")).rejects.toThrow(/saisie-là/);
  });

  it("still archives an ordinary line", async () => {
    const service = withRow(line(null));
    await expect(service.archive("t-1", bdeScope(UMBRELLA), "u-1")).resolves.toBeDefined();
  });

  it("still archives a line generated by something that is not a running sum", async () => {
    // An NDF line is written once from a document that is itself the record, so
    // deleting it loses no total. Only the cotisation batch is a live sum.
    const service = withRow(line("EXPENSE_REPORT"));
    await expect(service.archive("t-1", bdeScope(UMBRELLA), "u-1")).resolves.toBeDefined();
  });
});

/**
 * A generated line keeps the fields its source derives, except that a
 * cotisation refund may be restated to the day and channel the money really
 * went back by, since it can no longer be deleted.
 */
describe("editing a generated ledger line", () => {
  const { service } = makeService();
  const check = (sourceType: string, dto: Record<string, unknown>) => () =>
    (
      service as unknown as {
        assertDerivedFieldsUntouched: (e: unknown, d: unknown) => void;
      }
    ).assertDerivedFieldsUntouched(
      {
        sourceType,
        date: "2026-10-07",
        amount: "20.00",
        paymentMethod: "LYDIA",
        direction: "EXPENSE",
      },
      dto,
    );

  it("lets a refund move to the real refund's day and method", () => {
    expect(
      check("COTISATION_REFUND", { date: "2026-10-02", paymentMethod: "VIREMENT" }),
    ).not.toThrow();
  });

  it("keeps a refund's amount and direction", () => {
    expect(check("COTISATION_REFUND", { amount: 10 })).toThrow(/le montant/);
    expect(check("COTISATION_REFUND", { direction: "INCOME" })).toThrow(/le sens/);
  });

  it("refuses turning a refund into a transfer, which would flip the caisse leg", () => {
    expect(check("COTISATION_REFUND", { paymentMethod: "DEPOT_ESPECES" })).toThrow(
      /moyen de paiement/,
    );
  });

  it("still locks a batch line's date and method", () => {
    expect(check("COTISATION_BATCH", { date: "2026-10-02" })).toThrow(/la date/);
    expect(check("COTISATION_BATCH", { paymentMethod: "VIREMENT" })).toThrow(/moyen de paiement/);
  });
});
