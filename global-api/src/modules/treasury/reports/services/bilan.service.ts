import { Inject, Injectable } from "@nestjs/common";
import { and, eq, gte, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { transactions } from "@modules/treasury/transactions/entities/transaction.schema";
import { spendingEntities } from "@modules/organizations/entities/spending-entity.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { bdePoles } from "@modules/bde/entities/bde-pole.schema";
import { BilanEntityRow, BilanGroup, BilanQueryDto, BilanResponse } from "../dto/reports.dto";
import type { TreasuryScope } from "@modules/treasury/scope";

@Injectable()
export class BilanService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /**
   * @param books WHOSE ledger to total. Without it this method used to sum every
   * row in the table, which was right while the BDE kept the only set of books
   * and would publish an association's private accounts to the BDE the day it
   * stopped being. This is the single most load-bearing predicate in the module.
   * @param parentOrgId The analytic axis: only the lines parented to this org.
   * An A&C's bilan passes its own id, which on the BDE's books is what keeps a
   * club to its own lines; never a value from the request.
   */
  async compute(
    query: BilanQueryDto,
    books: TreasuryScope,
    parentOrgId?: string,
  ): Promise<BilanResponse> {
    const conditions: SQL[] = [
      eq(transactions.ownerOrgId, books),
      isNull(transactions.deletedAt),
      // DEPOT_ESPECES is not a result: the same euros changing container. Left
      // in, it inflated "Total des recettes" by every deposit under "Non
      // catégorisé". It carries no spending entity by construction, so
      // excluding it removes no analytic line, only noise from the totals.
      //
      // REEQUILIBRAGE stays in, at Robin's request (2026-10-01). It was held
      // out alongside, but a rééquilibrage carries a spending entity like any
      // line, so excluding it hid real lines from their entity. The cost: an
      // opening balance entered as one counts as a recette when it falls in
      // the period.
      sql`${transactions.paymentMethod} <> 'DEPOT_ESPECES'`,
    ];
    if (query.from) conditions.push(gte(transactions.date, query.from));
    if (query.to) conditions.push(lte(transactions.date, query.to));
    if (parentOrgId) conditions.push(eq(spendingEntities.parentOrgId, parentOrgId));
    const where = and(...conditions)!;

    const rows = await this.db
      .select({
        spendingEntityId: transactions.spendingEntityId,
        entityName: spendingEntities.name,
        entityKind: spendingEntities.kind,
        parentOrgId: spendingEntities.parentOrgId,
        parentOrgName: organizations.name,
        bdePoleId: spendingEntities.bdePoleId,
        bdePoleName: bdePoles.name,
        income: sql<string>`COALESCE(SUM(CASE WHEN ${transactions.direction} = 'INCOME' THEN ${transactions.amount}::numeric ELSE 0 END), 0)::text`,
        expense: sql<string>`COALESCE(SUM(CASE WHEN ${transactions.direction} = 'EXPENSE' THEN ${transactions.amount}::numeric ELSE 0 END), 0)::text`,
      })
      .from(transactions)
      .leftJoin(spendingEntities, eq(spendingEntities.id, transactions.spendingEntityId))
      .leftJoin(organizations, eq(organizations.id, spendingEntities.parentOrgId))
      .leftJoin(bdePoles, eq(bdePoles.id, spendingEntities.bdePoleId))
      .where(where)
      .groupBy(
        transactions.spendingEntityId,
        spendingEntities.name,
        spendingEntities.kind,
        spendingEntities.parentOrgId,
        organizations.name,
        spendingEntities.bdePoleId,
        bdePoles.name,
      );

    // Every line these books carry, idle ones included, at zero: a month's
    // export must list each club and pôle even when nothing moved, or a blank
    // reads as a missing line (treasurer's request, 2026-10-05). The books' own
    // lines, plus every club's on the BDE's books (a club banks with the BDE,
    // see ownBooks). An association's lines only show when they carry money.
    const idle = await this.db
      .select({
        spendingEntityId: spendingEntities.id,
        entityName: spendingEntities.name,
        entityKind: spendingEntities.kind,
        parentOrgId: spendingEntities.parentOrgId,
        parentOrgName: organizations.name,
        bdePoleId: spendingEntities.bdePoleId,
        bdePoleName: bdePoles.name,
      })
      .from(spendingEntities)
      .innerJoin(organizations, eq(organizations.id, spendingEntities.parentOrgId))
      .leftJoin(bdePoles, eq(bdePoles.id, spendingEntities.bdePoleId))
      .where(
        and(
          isNull(spendingEntities.deletedAt),
          isNull(organizations.deletedAt),
          eq(organizations.status, "ACTIVE"),
          parentOrgId
            ? eq(spendingEntities.parentOrgId, parentOrgId)
            : or(
                eq(spendingEntities.parentOrgId, books),
                and(
                  eq(organizations.type, "CLUB"),
                  sql`EXISTS (SELECT 1 FROM "organizations" u WHERE u.id = ${books} AND u.type = 'UMBRELLA')`,
                ),
              ),
        ),
      );
    const active = new Set(rows.map((r) => r.spendingEntityId));
    for (const e of idle) {
      if (!active.has(e.spendingEntityId)) rows.push({ ...e, income: "0", expense: "0" });
    }

    const entityRows: BilanEntityRow[] = rows.map((r) => {
      const income = Number(r.income);
      const expense = Number(r.expense);
      return {
        spendingEntityId: r.spendingEntityId,
        entityName: r.entityName ?? "Non catégorisé",
        entityKind: r.entityKind ?? "UNCATEGORIZED",
        parentOrgId: r.parentOrgId,
        parentOrgName: r.parentOrgName,
        bdePoleId: r.bdePoleId ?? null,
        bdePoleName: r.bdePoleName ?? null,
        income: income.toFixed(2),
        expense: expense.toFixed(2),
        net: (income - expense).toFixed(2),
      };
    });

    const byGroup = new Map<string, BilanGroup>();
    for (const row of entityRows) {
      const key = row.parentOrgId ?? "__uncategorized__";
      const groupName = row.parentOrgName ?? "Non catégorisé";
      const group = byGroup.get(key) ?? {
        parentOrgId: row.parentOrgId,
        parentOrgName: groupName,
        income: "0",
        expense: "0",
        net: "0",
        entities: [],
      };
      group.entities.push(row);
      group.income = (Number(group.income) + Number(row.income)).toFixed(2);
      group.expense = (Number(group.expense) + Number(row.expense)).toFixed(2);
      group.net = (Number(group.net) + Number(row.net)).toFixed(2);
      byGroup.set(key, group);
    }

    const groups = Array.from(byGroup.values()).sort((a, b) =>
      a.parentOrgName.localeCompare(b.parentOrgName),
    );
    for (const g of groups) {
      g.entities.sort((a, b) => a.entityName.localeCompare(b.entityName));
    }

    const totals = entityRows.reduce(
      (acc, r) => {
        acc.income = (Number(acc.income) + Number(r.income)).toFixed(2);
        acc.expense = (Number(acc.expense) + Number(r.expense)).toFixed(2);
        acc.net = (Number(acc.net) + Number(r.net)).toFixed(2);
        return acc;
      },
      { income: "0", expense: "0", net: "0" },
    );

    return {
      from: query.from ?? null,
      to: query.to ?? null,
      totals,
      groups,
    };
  }
}
