import { describe, expect, it } from "vitest";
import { MandateReportService } from "./mandate-report.service";
import type { BilanService } from "./bilan.service";
import type { MandateService } from "@common/mandate/mandate.service";
import type { BilanEntityRow, BilanQueryDto, BilanResponse } from "../dto/reports.dto";
import type { TreasuryScope } from "@modules/treasury/scope";

const BOOKS = "umbrella-org" as TreasuryScope;

const line = (entityName: string, parentOrgName: string, bdePoleName: string | null) =>
  ({
    spendingEntityId: `e-${entityName}`,
    entityName,
    entityKind: "ORG_LINE",
    parentOrgId: parentOrgName,
    parentOrgName,
    bdePoleId: bdePoleName,
    bdePoleName,
    income: "100.00",
    expense: "40.00",
    net: "60.00",
  }) satisfies BilanEntityRow;

describe("MandateReportService is the bilan over the mandate window", () => {
  it("asks for the mandate's dates and flattens the bilan, pôle first in the sort", async () => {
    let asked: BilanQueryDto | undefined;
    const bilan = {
      compute: (query: BilanQueryDto) => {
        asked = query;
        return Promise.resolve({
          from: query.from ?? null,
          to: query.to ?? null,
          totals: { income: "300.00", expense: "120.00", net: "180.00" },
          groups: [
            {
              parentOrgId: "BDE",
              parentOrgName: "BDE",
              income: "200.00",
              expense: "80.00",
              net: "120.00",
              entities: [line("WEI", "BDE", null), line("Concerts", "BDE", "BDA")],
            },
            {
              parentOrgId: "Astro",
              parentOrgName: "Astro",
              income: "100.00",
              expense: "40.00",
              net: "60.00",
              entities: [line("Sorties", "Astro", null)],
            },
          ],
        } satisfies BilanResponse);
      },
    } as unknown as BilanService;
    const mandate = {
      mandateWindow: () => ({ from: "2026-02-15", to: "2027-02-14" }),
    } as unknown as MandateService;

    const report = await new MandateReportService(bilan, mandate).compute(BOOKS, "2026-2027");

    expect(asked).toEqual({ from: "2026-02-15", to: "2027-02-14" });
    // "Astro" < "BDE" < "Pôle BDA": the pôle line no longer hides under "BDE".
    expect(report.rows.map((r) => r.entityName)).toEqual(["Sorties", "WEI", "Concerts"]);
    expect(report.rows[0]).toMatchObject({
      income: "100.00",
      expense: "40.00",
      difference: "60.00",
    });
    expect(report.totals).toEqual({ income: "300.00", expense: "120.00", difference: "180.00" });
  });
});
