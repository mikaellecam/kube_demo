import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, gte, inArray, isNull, lt, lte, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { addDays } from "@common/auth/charter-access";
import { transactions } from "@modules/treasury/transactions/entities/transaction.schema";
import { spendingEntities } from "@modules/organizations/entities/spending-entity.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { bdePoles } from "@modules/bde/entities/bde-pole.schema";
import type { TreasuryScope } from "@modules/treasury/scope";

export interface AccountStatementRow {
  id: string;
  date: string;
  label: string;
  /**
   * The analytic line, by id. Carried alongside the name because callers that
   * group by entity (the budget prévisionnel) must key on something stable:
   * names are only unique per parent org, so keying on them works exactly until
   * a statement spans more than one.
   */
  spendingEntityId: string | null;
  spendingEntityName: string | null;
  /** The line's BDE pôle, so the PDF can split an org's relevé the way the bilan does. */
  bdePoleId: string | null;
  bdePoleName: string | null;
  direction: "INCOME" | "EXPENSE";
  amount: string;
  paymentMethod: string;
  /** Cumulative balance, starting from `opening` (0 without a `from`). */
  runningBalance: string;
}

export interface AccountStatementContext {
  scope: "ORG" | "BDE_POLE" | "SPENDING_ENTITY";
  orgId: string | null;
  orgName: string | null;
  /** Only set for the BDE_POLE scope: every BDE line carrying that pôle. */
  bdePoleId: string | null;
  bdePoleName: string | null;
  spendingEntityId: string | null;
  spendingEntityName: string | null;
  /** Lower bound of the period; `null` means "from the beginning of the ledger". */
  from: string | null;
  /** Upper bound; `null` means "up to today / no upper bound". */
  to: string | null;
}

export interface AccountStatement {
  context: AccountStatementContext;
  /**
   * The scope's balance the day before `from`, carried into the period. Null
   * without a `from`: the statement then starts at the beginning of the ledger.
   */
  opening: { date: string; balance: string } | null;
  rows: AccountStatementRow[];
  totals: {
    income: string;
    expense: string;
    net: string;
    count: number;
  };
}

export interface AccountStatementQuery {
  orgId?: string;
  bdePoleId?: string;
  spendingEntityId?: string;
  /** Optional. When absent the statement runs over the full ledger. */
  from?: string;
  /** Optional. When absent (and `from` is set) treat as "up to today". */
  to?: string;
}

/** Income/expense rollup for one org over a window. */
export interface AccountStatementTotals {
  income: string;
  expense: string;
  net: string;
  count: number;
}

@Injectable()
export class AccountStatementService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /**
   * @param books WHOSE ledger the rows come from. Deliberately a separate
   * argument from `query.orgId`, which is the ANALYTIC axis: for a club the two
   * differ (`books` is the UMBRELLA, the axis is the club, because the BDE holds
   * a club's money) and for an association's own books they are equal. They are
   * both org ids, so they are named apart rather than positioned apart, and
   * `books` is branded so a request value cannot reach it.
   */
  async compute(query: AccountStatementQuery, books: TreasuryScope): Promise<AccountStatement> {
    if (!query.orgId && !query.bdePoleId && !query.spendingEntityId) {
      throw new BadRequestException(
        "Préciser orgId, bdePoleId ou spendingEntityId pour générer un relevé",
      );
    }

    const context = await this.resolveContext(query);

    // Build the spending-entity filter:
    //   - ORG scope → all entities whose parent_org_id = orgId
    //   - BDE_POLE scope → all entities whose bde_pole_id = bdePoleId
    //   - SPENDING_ENTITY scope → just the one entity
    const conditions: SQL[] = [eq(transactions.ownerOrgId, books), isNull(transactions.deletedAt)];
    if (context.scope === "SPENDING_ENTITY") {
      conditions.push(eq(transactions.spendingEntityId, context.spendingEntityId!));
    } else if (context.scope === "BDE_POLE") {
      conditions.push(
        sql`${transactions.spendingEntityId} IN (
          SELECT ${spendingEntities.id} FROM ${spendingEntities}
          WHERE ${spendingEntities.bdePoleId} = ${context.bdePoleId}
        )`,
      );
    } else {
      conditions.push(
        sql`${transactions.spendingEntityId} IN (
          SELECT ${spendingEntities.id} FROM ${spendingEntities}
          WHERE ${spendingEntities.parentOrgId} = ${context.orgId}
        )`,
      );
    }

    // What the scope held the day before the period: the statement's first
    // line, and where its Solde column starts, so a month's relevé ends on what
    // the scope holds rather than on the month's net alone.
    let opening: AccountStatement["opening"] = null;
    if (query.from) {
      const [before] = await this.db
        .select({
          balance: sql<string>`COALESCE(SUM(CASE WHEN ${transactions.direction} = 'INCOME'
            THEN ${transactions.amount}::numeric ELSE -${transactions.amount}::numeric END), 0)::text`,
        })
        .from(transactions)
        .where(and(...conditions, lt(transactions.date, query.from)));
      opening = { date: addDays(query.from, -1), balance: Number(before.balance).toFixed(2) };
    }

    if (query.from) conditions.push(gte(transactions.date, query.from));
    if (query.to) conditions.push(lte(transactions.date, query.to));
    const where = and(...conditions)!;

    const rows = await this.db
      .select({
        id: transactions.id,
        date: transactions.date,
        label: transactions.label,
        spendingEntityId: transactions.spendingEntityId,
        spendingEntityName: spendingEntities.name,
        bdePoleId: spendingEntities.bdePoleId,
        bdePoleName: bdePoles.name,
        direction: transactions.direction,
        amount: transactions.amount,
        paymentMethod: transactions.paymentMethod,
      })
      .from(transactions)
      .leftJoin(spendingEntities, eq(spendingEntities.id, transactions.spendingEntityId))
      .leftJoin(bdePoles, eq(bdePoles.id, spendingEntities.bdePoleId))
      .where(where)
      .orderBy(asc(transactions.date), asc(transactions.createdAt));

    let running = Number(opening?.balance ?? 0);
    let income = 0;
    let expense = 0;
    const statementRows: AccountStatementRow[] = rows.map((r) => {
      const amount = Number(r.amount);
      if (r.direction === "INCOME") {
        running += amount;
        income += amount;
      } else {
        running -= amount;
        expense += amount;
      }
      return {
        id: r.id,
        date: r.date,
        label: r.label,
        spendingEntityId: r.spendingEntityId,
        spendingEntityName: r.spendingEntityName,
        bdePoleId: r.bdePoleId ?? null,
        bdePoleName: r.bdePoleName ?? null,
        direction: r.direction,
        amount: amount.toFixed(2),
        paymentMethod: r.paymentMethod,
        runningBalance: running.toFixed(2),
      };
    });

    return {
      context,
      opening,
      rows: statementRows,
      totals: {
        income: income.toFixed(2),
        expense: expense.toFixed(2),
        net: (income - expense).toFixed(2),
        count: statementRows.length,
      },
    };
  }

  /**
   * Income/expense totals per org for a window, batched.
   *
   * `compute()` must never be called in a loop: it returns EVERY transaction row
   * for the org and walks them in JS to build a running balance, so N orgs is N
   * full scans. This is the aggregate-only form for cross-org views: one grouped
   * query whatever the org count.
   */
  async totalsByOrg(
    orgIds: string[],
    window: { from: string; to: string },
    books: TreasuryScope,
  ): Promise<Map<string, AccountStatementTotals>> {
    const map = new Map<string, AccountStatementTotals>();
    if (orgIds.length === 0) return map;

    const rows = await this.db
      .select({
        orgId: spendingEntities.parentOrgId,
        direction: transactions.direction,
        total: sql<string>`coalesce(sum(${transactions.amount}), 0)`,
        count: sql<number>`count(*)::int`,
      })
      .from(transactions)
      .innerJoin(spendingEntities, eq(spendingEntities.id, transactions.spendingEntityId))
      .where(
        and(
          eq(transactions.ownerOrgId, books),
          isNull(transactions.deletedAt),
          isNull(spendingEntities.deletedAt),
          inArray(spendingEntities.parentOrgId, orgIds),
          gte(transactions.date, window.from),
          lte(transactions.date, window.to),
        ),
      )
      .groupBy(spendingEntities.parentOrgId, transactions.direction);

    for (const row of rows) {
      const current = map.get(row.orgId) ?? {
        income: "0.00",
        expense: "0.00",
        net: "0.00",
        count: 0,
      };
      const amount = Number(row.total).toFixed(2);
      if (row.direction === "INCOME") current.income = amount;
      else current.expense = amount;
      current.count += row.count;
      current.net = (Number(current.income) - Number(current.expense)).toFixed(2);
      map.set(row.orgId, current);
    }
    return map;
  }

  private async resolveContext(query: AccountStatementQuery): Promise<AccountStatementContext> {
    const from = query.from ?? null;
    const to = query.to ?? null;
    if (query.spendingEntityId) {
      const [row] = await this.db
        .select({
          id: spendingEntities.id,
          name: spendingEntities.name,
          parentOrgId: spendingEntities.parentOrgId,
          parentOrgName: organizations.name,
        })
        .from(spendingEntities)
        .leftJoin(organizations, eq(organizations.id, spendingEntities.parentOrgId))
        .where(eq(spendingEntities.id, query.spendingEntityId))
        .limit(1);
      if (!row) throw new NotFoundException(`Spending entity ${query.spendingEntityId} not found`);
      return {
        scope: "SPENDING_ENTITY",
        spendingEntityId: row.id,
        spendingEntityName: row.name,
        orgId: row.parentOrgId,
        orgName: row.parentOrgName,
        bdePoleId: null,
        bdePoleName: null,
        from,
        to,
      };
    }

    if (query.bdePoleId) {
      const [row] = await this.db
        .select({ id: bdePoles.id, name: bdePoles.name })
        .from(bdePoles)
        .where(and(eq(bdePoles.id, query.bdePoleId), isNull(bdePoles.deletedAt)))
        .limit(1);
      if (!row) throw new NotFoundException(`BDE pole ${query.bdePoleId} not found`);
      return {
        scope: "BDE_POLE",
        bdePoleId: row.id,
        bdePoleName: row.name,
        orgId: null,
        orgName: null,
        spendingEntityId: null,
        spendingEntityName: null,
        from,
        to,
      };
    }

    const [row] = await this.db
      .select({ id: organizations.id, name: organizations.name })
      .from(organizations)
      .where(and(eq(organizations.id, query.orgId!), isNull(organizations.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Organization ${query.orgId} not found`);
    return {
      scope: "ORG",
      orgId: row.id,
      orgName: row.name,
      bdePoleId: null,
      bdePoleName: null,
      spendingEntityId: null,
      spendingEntityName: null,
      from,
      to,
    };
  }
}
