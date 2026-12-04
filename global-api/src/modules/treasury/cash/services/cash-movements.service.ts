import { Inject, Injectable } from "@nestjs/common";
import { and, eq, gte, isNull, lte, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { cashMovements, cashRegisters } from "../entities/cash.schema";
import { CashMovementListRow, CashMovementQueryDto, CashMovementType } from "../dto/cash.dto";
import type { PaginatedResult } from "@common/dto/pagination.dto";
import type { TreasuryScope } from "@modules/treasury/scope";

@Injectable()
export class CashMovementsService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async list(
    query: CashMovementQueryDto,
    books: TreasuryScope,
  ): Promise<PaginatedResult<CashMovementListRow>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 100;
    const offset = (page - 1) * limit;

    // Seeded, not appended: the fallback below is `sql`true`` when `conditions`
    // is empty, which would otherwise expose archived movements on an unfiltered
    // list. The window frame for `running_balance` is computed after WHERE, so
    // this one predicate keeps the balance, the rows and the count consistent.
    const conditions: SQL[] = [
      // `cash_movements` has no owner column of its own: a movement belongs to
      // whoever owns its register, so it scopes through the parent rather than
      // carrying a second value that could disagree with it.
      sql`${cashMovements.cashRegisterId} IN (
        SELECT ${cashRegisters.id} FROM ${cashRegisters}
        WHERE ${cashRegisters.ownerOrgId} = ${books}
      )`,
      isNull(cashMovements.deletedAt),
    ];
    if (query.from) conditions.push(gte(cashMovements.date, query.from));
    if (query.to) conditions.push(lte(cashMovements.date, query.to));
    if (query.type) conditions.push(eq(cashMovements.type, query.type));
    const where = conditions.length > 0 ? and(...conditions)! : sql`true`;

    const result = await this.db.execute<{
      id: string;
      date: string;
      description: string;
      type: CashMovementType;
      amount_in: string;
      amount_out: string;
      created_by: string | null;
      created_at: Date;
      updated_at: Date;
      deleted_at: Date | null;
      running_balance: string;
      created_by_name: string | null;
      updated_by_name: string | null;
    }>(sql`
      SELECT
        ${cashMovements}.*,
        -- ROWS, not the default RANGE, with id as the final tiebreaker. A
        -- RANGE frame ends at CURRENT ROW plus every PEER, and created_at is
        -- the transaction start time, so movements written together on one date
        -- all showed the group total instead of a running balance. Same defect
        -- fixed in transactions and bank_entries.
        SUM(${cashMovements.amountIn}::numeric - ${cashMovements.amountOut}::numeric)
          OVER (
            ORDER BY ${cashMovements.date} ASC, ${cashMovements.createdAt} ASC, ${cashMovements.id} ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
          ) AS running_balance,
        "creator"."name" AS created_by_name,
        "editor"."name" AS updated_by_name
      FROM ${cashMovements}
      LEFT JOIN "user" AS "creator" ON "creator"."id" = ${cashMovements.createdBy}
      LEFT JOIN "user" AS "editor" ON "editor"."id" = ${cashMovements.updatedBy}
      WHERE ${where}
      ORDER BY ${cashMovements.date} DESC, ${cashMovements.createdAt} DESC, ${cashMovements.id} DESC
      LIMIT ${limit} OFFSET ${offset}
    `);

    const totalRows = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(cashMovements)
      .where(where);
    const total = totalRows[0]?.count ?? 0;

    const data: CashMovementListRow[] = result.rows.map((r) => ({
      id: r.id,
      date: r.date,
      description: r.description,
      type: r.type,
      amountIn: r.amount_in,
      amountOut: r.amount_out,
      createdBy: r.created_by,
      // `db.execute()` returns raw pg rows whose timestamp columns may come
      // back as either Date (node-pg default parser) or string (Bun runtime
      // quirk). `new Date()` normalizes both — calling .toISOString() directly
      // on a string crashes with "is not a function".
      createdAt: new Date(r.created_at).toISOString(),
      runningBalance: r.running_balance,
      createdByName: r.created_by_name,
      updatedByName: r.updated_by_name,
    }));

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /*
    No create, update or delete.

    Every live movement is written by `TransactionCashLegService` from the
    compta détaillée line it mirrors, so the only thing a hand-written one could
    do is disagree with the ledger. Editing a mirror was undone by the next
    `sync()` of its transaction, and deleting one was undone even more quietly:
    `cash_movements_source_uniq` is partial on `deleted_at IS NULL`, so the next
    sync inserted a replacement and the deletion vanished.

    `TransactionCashLegService` writes the table directly rather than through
    this service, so nothing here was load-bearing for it.
  */
}
