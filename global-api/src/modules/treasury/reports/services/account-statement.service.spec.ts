import { describe, expect, it } from "vitest";
import { AccountStatementService } from "./account-statement.service";
import type { Database } from "@common/database/database.module";
import type { TreasuryScope } from "@modules/treasury/scope";

const BOOKS = "umbrella-org" as TreasuryScope;

/**
 * One queued result per select, in issue order: the org lookup (ends in
 * `.limit()`), the balance before `from` (awaited off `.where()`), then the
 * period's rows (ends in `.orderBy()`). Refuses an extra select, so a statement
 * without a `from` that still queried the opening balance would fail here.
 */
const dbQueue = (results: unknown[][]): Database => {
  const queue = [...results];
  const next = () => {
    const result = queue.shift();
    if (!result) throw new Error("unexpected query: no fixture left");
    return Promise.resolve(result);
  };
  const chain: Record<string, unknown> = {
    select: () => chain,
    from: () => chain,
    leftJoin: () => chain,
    limit: () => next(),
    orderBy: () => next(),
    where: () => ({ ...chain, then: (r: (v: unknown) => void) => next().then(r) }),
  };
  return chain as unknown as Database;
};

const ORG = [{ id: "org-1", name: "BDE" }];
const row = (direction: "INCOME" | "EXPENSE", amount: string) => ({
  id: `${direction}-${amount}`,
  date: "2026-10-10",
  label: "x",
  spendingEntityId: "se-1",
  spendingEntityName: "Pôle",
  direction,
  amount,
  paymentMethod: "VIREMENT",
});

describe("account statement opening balance", () => {
  it("carries the balance before `from` into the Solde column", async () => {
    const s = await new AccountStatementService(
      dbQueue([ORG, [{ balance: "500.00" }], [row("INCOME", "100.00"), row("EXPENSE", "30.00")]]),
    ).compute({ orgId: "org-1", from: "2026-10-01", to: "2026-10-31" }, BOOKS);

    expect(s.opening).toEqual({ date: "2026-09-30", balance: "500.00" });
    expect(s.rows.map((r) => r.runningBalance)).toEqual(["600.00", "570.00"]);
    // Totals stay the period's flows: the carried balance is a stock.
    expect(s.totals.net).toBe("70.00");
  });

  it("starts at zero with no opening line when the statement has no `from`", async () => {
    const s = await new AccountStatementService(dbQueue([ORG, [row("INCOME", "100.00")]])).compute(
      { orgId: "org-1" },
      BOOKS,
    );

    expect(s.opening).toBeNull();
    expect(s.rows[0].runningBalance).toBe("100.00");
  });
});
