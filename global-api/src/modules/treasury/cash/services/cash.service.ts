import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { cashMovements, cashRegisters } from "../entities/cash.schema";
import type { TreasuryScope } from "@modules/treasury/scope";
import { CashSummary } from "../dto/cash.dto";

@Injectable()
export class CashService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /**
   * The books' caisse as the page header reads it.
   *
   * Aggregated straight over the movements rather than off a register row, so a
   * set of books that has never taken a euro in cash answers 0 instead of
   * having a caisse conjured up by a GET. The row is created by the first thing
   * that actually puts money in it.
   */
  async summary(books: TreasuryScope): Promise<CashSummary> {
    const [row] = await this.db
      .select({
        balance: sql<string>`COALESCE(SUM(${cashMovements.amountIn}::numeric - ${cashMovements.amountOut}::numeric), 0)::text`,
        lastMovementDate: sql<string | null>`MAX(${cashMovements.date})`,
      })
      .from(cashMovements)
      .where(
        and(
          // `cash_movements` carries no owner of its own: a movement belongs to
          // whoever owns its register.
          sql`${cashMovements.cashRegisterId} IN (
            SELECT ${cashRegisters.id} FROM ${cashRegisters}
            WHERE ${cashRegisters.ownerOrgId} = ${books}
          )`,
          isNull(cashMovements.deletedAt),
        ),
      );

    return {
      balance: row?.balance ?? "0",
      lastMovementDate: row?.lastMovementDate ?? null,
    };
  }
}

/**
 * The id of a set of books' caisse, created if it does not exist yet.
 *
 * Every case has an answer, which is the point. The setting this replaced
 * (`app_settings.cotisation_cash_register_id`) could be left empty, and an empty
 * setting meant the cash leg was skipped in silence. That was tolerable while
 * the caisse was a side book kept in parallel; now it would mean the books
 * quietly stop balancing.
 *
 * Creating one on first use is not the server making a policy choice: since
 * 0108 a set of books has one caisse, so there is only one possible answer.
 *
 * A free function rather than a second injected provider: `CashMovementsService`
 * and `TransactionCashLegService` live in different modules, and an
 * unexported-service injection passes lint, tsc and vitest and only blows up at
 * boot.
 */
export async function ensureCashRegister(tx: Database, books: TreasuryScope): Promise<string> {
  const existing = await liveRegister(tx, books);
  if (existing) return existing;

  // `cash_registers_owner_uniq` is what decides the race. The loser's insert
  // does nothing and returns no row, and under READ COMMITTED its next SELECT
  // sees the winner's committed row.
  const [created] = await tx
    .insert(cashRegisters)
    .values({ ownerOrgId: books })
    .onConflictDoNothing()
    .returning({ id: cashRegisters.id });
  if (created) return created.id;

  const raced = await liveRegister(tx, books);
  if (raced) return raced;
  throw new Error(`Could not resolve a caisse for books ${books}`);
}

async function liveRegister(tx: Database, books: TreasuryScope): Promise<string | null> {
  const [row] = await tx
    .select({ id: cashRegisters.id })
    .from(cashRegisters)
    .where(and(eq(cashRegisters.ownerOrgId, books), isNull(cashRegisters.deletedAt)))
    // `cash_registers_owner_uniq` makes this a single row. The ordering costs
    // nothing against a table with one row per set of books, and keeps the
    // answer stable if the index is ever dropped or one is archived by hand.
    .orderBy(asc(cashRegisters.createdAt), asc(cashRegisters.id));
  return row?.id ?? null;
}
