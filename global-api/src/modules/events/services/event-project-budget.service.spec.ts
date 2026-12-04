import { describe, expect, it, vi } from "vitest";
import { GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import {
  EventProjectBudgetService,
  plannedTotals,
  sumTotals,
} from "./event-project-budget.service";

describe("budget totals", () => {
  it("sum in cents, so 0.10 + 0.20 is 0.30", () => {
    expect(
      plannedTotals([
        { direction: "INCOME", amount: "0.10" },
        { direction: "INCOME", amount: "0.20" },
        { direction: "EXPENSE", amount: "1200.00" },
      ]),
    ).toEqual({ income: "0.30", expense: "1200.00", net: "-1199.70" });
  });

  it("are zero when empty", () => {
    expect(sumTotals([])).toEqual({ income: "0.00", expense: "0.00", net: "0.00" });
  });
});

/** The ledger is the treasury's to show: no grant, no Bilan read at all. */
describe("budget actuals", () => {
  const db = {
    select: () => db,
    from: () => db,
    where: () => db,
    orderBy: () => Promise.resolve([]),
  };
  const bilan = { compute: vi.fn() };
  const service = new EventProjectBudgetService(
    db as never,
    { requireProject: vi.fn() } as never,
    bilan as never,
    { umbrellaOrgId: vi.fn() } as never,
    {} as never,
  );
  const user = (grants: AuthenticatedUser["grants"]) =>
    ({ sub: "u", groups: ["bde"], group: "bde-staff", grants }) as unknown as AuthenticatedUser;

  it("are null without the treasury grant, and the Bilan is never computed", async () => {
    const res = await service.summary("p", user([{ module: "events", level: GrantLevel.WRITE }]));
    expect(res.actuals).toBeNull();
    expect(bilan.compute).not.toHaveBeenCalled();
  });
});
