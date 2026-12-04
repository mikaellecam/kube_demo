import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { AccountStatementExportService } from "./account-statement-export.service";
import type { AccountStatement, AccountStatementRow } from "./account-statement.service";
import type { AccountStatementPdfData, AccountStatementPdfGroup } from "@common/pdf/pdf.service";

const row = (
  entity: string,
  pole: string | null,
  direction: "INCOME" | "EXPENSE",
  amount: string,
): AccountStatementRow => ({
  id: `${entity}-${amount}`,
  date: "2026-09-02",
  label: "x",
  spendingEntityId: `se-${entity}`,
  spendingEntityName: entity,
  bdePoleId: pole && `pole-${pole}`,
  bdePoleName: pole,
  direction,
  amount,
  paymentMethod: "VIREMENT",
  runningBalance: "0.00",
});

const ROWS = [
  row("Théâtre", "Culture", "EXPENSE", "40.00"),
  row("Concerts", "Culture", "INCOME", "450.00"),
  row("Loisirs", null, "INCOME", "10.10"),
  row("Concerts", "Culture", "EXPENSE", "120.00"),
  row("Loisirs", null, "EXPENSE", "10.10"),
];

/** The data `toPdf` hands the renderer for a statement over `ROWS` at `scope`. */
const pdfData = async (scope: AccountStatement["context"]["scope"]) => {
  let data: AccountStatementPdfData | undefined;
  const pdf = {
    generateAccountStatement: (d: AccountStatementPdfData) => {
      data = d;
      return Promise.resolve("x");
    },
  };
  const files = { openStream: () => Promise.resolve(Readable.from([])) };
  const bdeInfo = { get: () => Promise.reject(new Error("none")) };
  await new AccountStatementExportService(
    pdf as never,
    {} as never,
    files as never,
    bdeInfo as never,
  ).toPdf({
    context: { scope } as AccountStatement["context"],
    opening: null,
    rows: ROWS,
    totals: { income: "460.10", expense: "170.10", net: "290.00", count: ROWS.length },
  });
  return data!;
};

/** name: net, with the lines and running Soldes underneath. */
const shape = (g: AccountStatementPdfGroup): unknown => ({
  [`${g.name}: ${g.net}`]: g.groups.length
    ? g.groups.map(shape)
    : g.rows.map((r) => r.runningBalance),
});

describe("relevé PDF grouping", () => {
  it("splits an org's relevé by pôle then line, pôles first, Solde restarting per line", async () => {
    const { groups } = await pdfData("ORG");
    expect(groups!.map(shape)).toEqual([
      { "Pôle Culture: 290": [{ "Concerts: 330": [450, 330] }, { "Théâtre: -40": [-40] }] },
      // Nets to exactly 0, not -0: the PDF would print -0,00.
      { "Loisirs: 0": [10.1, 0] },
    ]);
    expect(Object.is(groups![1].net, -0)).toBe(false);
  });

  it("skips the pôle level on a pôle's relevé, whose title already names it", async () => {
    const { groups } = await pdfData("BDE_POLE");
    expect(groups!.map((g) => g.name)).toEqual(["Concerts", "Loisirs", "Théâtre"]);
  });

  it("leaves one line's relevé flat and chronological", async () => {
    expect((await pdfData("SPENDING_ENTITY")).groups).toBeNull();
  });
});
