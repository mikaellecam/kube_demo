import { describe, expect, it } from "vitest";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { MyOrgTreasuryService } from "./my-org-treasury.service";
import { MandateService } from "@common/mandate/mandate.service";
import type { AcMandatesService } from "@modules/organizations/services/ac-mandates.service";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import type { Database } from "@common/database/database.module";
import type { AccountStatement } from "@modules/treasury/reports/services/account-statement.service";
import type { BudgetsService } from "@modules/treasury/budgets/services/budgets.service";
import type { SpendingEntitiesService } from "@modules/organizations/services/spending-entities.service";
import type { AccountStatementService } from "@modules/treasury/reports/services/account-statement.service";
import type { OrganizationsService } from "@modules/organizations/services/organizations.service";
import type { AcAccessService } from "@modules/ac-access/services/ac-access.service";
import { OrgBudgetLinesService } from "@modules/treasury/budgets/services/org-budget-lines.service";

/**
 * Minimal Drizzle double: every builder method returns the chain, and the
 * terminal `limit()` resolves the rows. Enough for the single
 * `select().from().where().limit()` this service issues, and no more — a query
 * shaped differently will fail loudly rather than silently return nothing.
 */
const dbReturning = (rows: unknown[]): Database => {
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    limit: () => Promise.resolve(rows),
  };
  return chain as unknown as Database;
};

/** A db that must never be reached — proves a check rejected before any query. */
const inertDb = new Proxy(
  {},
  {
    get() {
      throw new Error("database must not be touched");
    },
  },
) as Database;

const user = (orgId: string | null): AuthenticatedUser => ({
  sub: "user-sub",
  email: "club@insahdf.fr",
  name: "Club",
  isRoleAccount: false,
  fullAccess: false,
  groups: [],
  group: AuthGroup.AC_ACCOUNT,
  orgId,
  grants: [],
});

const statementOf = (
  rows: { name: string | null; direction: "INCOME" | "EXPENSE"; amount: string }[],
): AccountStatement => {
  let income = 0;
  let expense = 0;
  for (const r of rows) {
    if (r.direction === "INCOME") income += Number(r.amount);
    else expense += Number(r.amount);
  }
  return {
    context: {
      scope: "ORG",
      orgId: "org-1",
      orgName: "Club Robotique",
      bdePoleId: null,
      bdePoleName: null,
      spendingEntityId: null,
      spendingEntityName: null,
      from: null,
      to: null,
    },
    opening: null,
    rows: rows.map((r, i) => ({
      id: `t-${i}`,
      date: "2026-03-01",
      label: `op ${i}`,
      spendingEntityId: r.name ? `e-${r.name}` : null,
      spendingEntityName: r.name,
      bdePoleId: null,
      bdePoleName: null,
      direction: r.direction,
      amount: r.amount,
      paymentMethod: "CARD",
      runningBalance: "0.00",
    })),
    totals: {
      income: income.toFixed(2),
      expense: expense.toFixed(2),
      net: (income - expense).toFixed(2),
      count: rows.length,
    },
  };
};

const build = (opts: {
  orgType: "CLUB" | "ASSOCIATION" | "UMBRELLA";
  statement?: AccountStatement;
  lines?: { name: string; entity: string | null; amount: string }[];
  treasuryAccess?: boolean;
  budgetLines?: unknown[];
  db?: Database;
}) => {
  const db = opts.db ?? dbReturning([{ id: "org-1", name: "Club Robotique", type: opts.orgType }]);
  const statement = {
    compute: () => Promise.resolve(opts.statement ?? statementOf([])),
  } as unknown as AccountStatementService;
  const budgets = {
    listForOrg: () =>
      Promise.resolve(
        (opts.lines ?? []).map((l, i) => ({
          id: `b-${i}`,
          name: l.name,
          spendingEntityId: `e-${i}`,
          allocatedAmount: l.amount,
          mandateYear: "2025-2026",
          comments: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          spendingEntityName: l.entity,
          parentOrgName: "Club Robotique",
        })),
      ),
  } as unknown as BudgetsService;
  const entities = {
    list: () => Promise.resolve({ data: [], total: 0, page: 1, limit: 200 }),
  } as unknown as SpendingEntitiesService;
  const organizations = {
    umbrellaOrgId: () => Promise.resolve("umbrella-1"),
  } as unknown as OrganizationsService;
  // Treasury access granted unless a case says otherwise; the toggle has its
  // own tests below.
  const acAccess = {
    canAccessTreasury: () => Promise.resolve(opts.treasuryAccess ?? true),
  } as unknown as AcAccessService;
  const orgBudgets = {
    listForOrg: () => Promise.resolve(opts.budgetLines ?? []),
    withActuals: OrgBudgetLinesService.prototype.withActuals,
  } as unknown as OrgBudgetLinesService;
  return new MyOrgTreasuryService(
    db,
    statement,
    budgets,
    entities,
    new MandateService(),
    organizations,
    // The year a screen defaults to comes from the org's own terms now; these
    // cases pin amounts, not years, so a fixed one keeps them readable.
    {
      defaultYearFor: () => Promise.resolve("2026-2027"),
    } as unknown as AcMandatesService,
    acAccess,
    orgBudgets,
  );
};

describe("MyOrgTreasuryService — scoping rules", () => {
  it("refuses a service account with no bound org before touching the database", async () => {
    // The org id comes from the session and nowhere else; without one there is
    // nothing to scope to, and falling through would query for `undefined`.
    const service = build({ orgType: "CLUB", db: inertDb });
    await expect(service.resolveOrg(user(null))).rejects.toThrow(ForbiddenException);
  });

  it("refuses the UMBRELLA org — the BDE uses the full treasury module", async () => {
    const service = build({ orgType: "UMBRELLA" });
    await expect(service.resolveOrg(user("org-1"))).rejects.toThrow(ForbiddenException);
  });

  it("reads an association's statement from its OWN books, not the BDE's", async () => {
    // The old contract refused this outright, because the BDE ledger says
    // nothing true about what an association holds. That is still true; what
    // changed is that the association now HAS books here, so the honest answer
    // is its own ledger rather than a 403.
    const service = build({ orgType: "ASSOCIATION" });
    await expect(service.statementFor(user("org-1"), {})).resolves.toBeDefined();
  });

  it("gives an association a balance, but no subvention `spent`", async () => {
    // `spent` means "how much of the subvention the BDE paid out on this org's
    // behalf", which only exists where the BDE holds the money. The BDE grants
    // an association a lump sum and the association then spends its own;
    // subtracting one from the other would compare unrelated numbers.
    const service = build({
      orgType: "ASSOCIATION",
      lines: [{ name: "Subvention BDA", entity: "BDA", amount: "1500.00" }],
      statement: statementOf([{ name: "BDA", direction: "EXPENSE", amount: "900.00" }]),
    });
    const summary = await service.summary(user("org-1"));
    expect(summary.ownBooks).toBe(true);
    expect(summary.subvention.allocated).toBe("1500.00");
    expect(summary.subvention.spent).toBeNull();
    // The whole subvention is still unpromised: there is no `spent` to subtract.
    expect(summary.subvention.remaining).toBe("1500.00");
    expect(summary.balance?.expense).toBe("900.00");
  });

  it("refuses the whole space to someone without the treasury toggle", async () => {
    // Dashboard access is not treasury access: the toggle is a second, narrower
    // grant that the org's officers hand out per person.
    const service = build({ orgType: "ASSOCIATION", treasuryAccess: false });
    await expect(service.summary(user("org-1"))).rejects.toThrow(ForbiddenException);
    await expect(service.statementFor(user("org-1"), {})).rejects.toThrow(ForbiddenException);
  });

  it("refuses own-books writes to a club, which has no accounts of its own", async () => {
    // Not a permission either: a club's money is on the BDE's books, so its way
    // onto them is the request queue the treasurer reviews.
    const service = build({ orgType: "CLUB" });
    await expect(service.resolveOwnBooks(user("org-1"))).rejects.toThrow(ForbiddenException);
  });

  it("opens the ledger to a club", async () => {
    const service = build({ orgType: "CLUB" });
    await expect(service.statementFor(user("org-1"), {})).resolves.toBeDefined();
  });

  it("refuses a line's relevé when the line belongs to another org", async () => {
    // On the BDE's books a line's relevé reads by the line alone, so a club
    // passing another club's line id would read that club's money.
    const foreign = statementOf([]);
    foreign.context = { ...foreign.context, scope: "SPENDING_ENTITY", orgId: "org-2" };
    const service = build({ orgType: "CLUB", statement: foreign });
    await expect(
      service.statementFor(user("org-1"), { spendingEntityId: "e-other" }),
    ).rejects.toThrow(NotFoundException);
  });
});

describe("MyOrgTreasuryService — club summary", () => {
  it("computes subvention spend and remaining from the mandate window", async () => {
    const service = build({
      orgType: "CLUB",
      lines: [{ name: "Subvention", entity: "Club Robotique", amount: "1000.00" }],
      statement: statementOf([
        { name: "Club Robotique", direction: "EXPENSE", amount: "250.00" },
        { name: "Club Robotique", direction: "EXPENSE", amount: "150.00" },
      ]),
    });
    const summary = await service.summary(user("org-1"));
    expect(summary.subvention.allocated).toBe("1000.00");
    expect(summary.subvention.spent).toBe("400.00");
    expect(summary.subvention.remaining).toBe("600.00");
    expect(summary.balance).toEqual({
      income: "0.00",
      expense: "400.00",
      net: "-400.00",
      count: 2,
    });
  });

  it("breaks spend down per spending entity, keeping funded-but-unspent lines", async () => {
    // An event with a budget and no spend yet is exactly what a club wants to
    // see; dropping it would make the breakdown lie by omission.
    const service = build({
      orgType: "CLUB",
      lines: [
        { name: "Gala", entity: "Gala", amount: "800.00" },
        { name: "Matériel", entity: "Matériel", amount: "200.00" },
      ],
      statement: statementOf([
        { name: "Gala", direction: "EXPENSE", amount: "300.00" },
        { name: "Gala", direction: "INCOME", amount: "500.00" },
      ]),
    });
    const summary = await service.summary(user("org-1"));
    const byName = Object.fromEntries((summary.entities ?? []).map((e) => [e.name, e]));

    expect(byName["Gala"]).toEqual({
      name: "Gala",
      allocated: "800.00",
      income: "500.00",
      expense: "300.00",
      net: "200.00",
    });
    expect(byName["Matériel"]).toEqual({
      name: "Matériel",
      allocated: "200.00",
      income: "0.00",
      expense: "0.00",
      net: "0.00",
    });
  });

  it("files transactions with no spending entity under « Non affecté »", async () => {
    const service = build({
      orgType: "CLUB",
      statement: statementOf([{ name: null, direction: "EXPENSE", amount: "42.00" }]),
    });
    const summary = await service.summary(user("org-1"));
    expect(summary.entities).toEqual([
      { name: "Non affecté", allocated: "0.00", income: "0.00", expense: "42.00", net: "-42.00" },
    ]);
  });
});

describe("budget prévisionnel", () => {
  const line = (over: Record<string, unknown> = {}) => ({
    line: {
      id: "l-1",
      label: "Salle",
      direction: "EXPENSE" as const,
      plannedAmount: "900.00",
      spendingEntityId: "e-Gala",
      comments: null,
      ...over,
    },
    spendingEntityName: "Gala",
  });

  it("measures an association's plan over its exercice, 1 Sept to 31 Aug", async () => {
    // The whole reason this lives on its own method: a club's actuals come from
    // the BDE's ledger over the mandate (Feb 15 to Feb 14), an association's
    // from its own books over the academic year. Same year label, six months
    // apart, and neither window looks wrong on its own.
    const service = build({ orgType: "ASSOCIATION", budgetLines: [line()] });
    const summary = await service.budget(user("org-1"), "2026-2027");
    expect(summary.from).toBe("2026-09-01");
    expect(summary.to).toBe("2027-08-31");
  });

  it("measures a club's plan over the BDE mandate window", async () => {
    const service = build({ orgType: "CLUB", budgetLines: [line()] });
    const summary = await service.budget(user("org-1"), "2026-2027");
    expect(summary.from).toBe("2026-02-15");
    expect(summary.to).toBe("2027-02-14");
  });

  it("pairs a planned line with what was actually spent on that entity", async () => {
    const service = build({
      orgType: "ASSOCIATION",
      budgetLines: [line()],
      statement: statementOf([{ name: "Gala", direction: "EXPENSE", amount: "950.00" }]),
    });
    const summary = await service.budget(user("org-1"), "2026-2027");
    expect(summary.lines[0].actualAmount).toBe("950.00");
    // Negative: the overspend reads as such rather than as a missing number.
    expect(summary.lines[0].difference).toBe("-50.00");
  });

  it("does not let two lines on one entity each claim the whole amount", async () => {
    // "Gala: salle" and "Gala: traiteur" share a spending entity, so a naive
    // lookup would report 950 twice against a ledger that only ever said 950.
    // The second reads zero: attributing it twice would produce a page whose
    // own totals disagree with it.
    const service = build({
      orgType: "ASSOCIATION",
      budgetLines: [line(), line({ id: "l-2", label: "Traiteur", plannedAmount: "800.00" })],
      statement: statementOf([{ name: "Gala", direction: "EXPENSE", amount: "950.00" }]),
    });
    const summary = await service.budget(user("org-1"), "2026-2027");
    expect(summary.lines.map((l) => l.actualAmount)).toEqual(["950.00", "0.00"]);
    // The total still comes from the ledger, so it stays true either way.
    expect(summary.totals.actualExpense).toBe("950.00");
    expect(summary.totals.plannedExpense).toBe("1700.00");
  });

  it("leaves a year-level line without an actual rather than inventing one", async () => {
    // With no entity to group on there is nothing to attribute, and a zero
    // would read as "we planned this and nothing happened".
    const service = build({
      orgType: "ASSOCIATION",
      budgetLines: [line({ spendingEntityId: null })],
      statement: statementOf([{ name: "Gala", direction: "EXPENSE", amount: "950.00" }]),
    });
    const summary = await service.budget(user("org-1"), "2026-2027");
    expect(summary.lines[0].actualAmount).toBeNull();
    expect(summary.lines[0].difference).toBeNull();
  });

  it("refuses the budget to someone without the treasury toggle", async () => {
    const service = build({ orgType: "CLUB", treasuryAccess: false });
    await expect(service.budget(user("org-1"))).rejects.toThrow(ForbiddenException);
  });
});
