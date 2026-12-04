import { Inject, Injectable } from "@nestjs/common";
import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { transactions } from "@modules/treasury/transactions/entities/transaction.schema";
import {
  bankAccountConfig,
  bankEntries,
} from "@modules/treasury/bank-entries/entities/bank-entry.schema";
import { cashMovements, cashRegisters } from "@modules/treasury/cash/entities/cash.schema";
import type { TreasuryScope } from "@modules/treasury/scope";
import { addDays, toIsoDate } from "@common/auth/charter-access";

/** One side of the books: what the ledger says, what really moved, and the gap. */
export interface ControlSide {
  /** Cumulative balance of the compta détaillée lines that belong to this side. */
  compta: string;
  /** Cash moved to or from the bank, which has no ledger line by design. */
  transferts: string;
  /** The real balance: the LCL account, or the caisse counted. */
  reel: string;
  /** `compta + transferts - reel`. Zero means the side is square. */
  ecart: string;
}

/** The bank account's compta balance at the end of a day. */
export interface BankBalance {
  date: string;
  balance: string;
}

export interface LedgerControl {
  date: string;
  banque: ControlSide;
  caisse: ControlSide;
  total: ControlSide;
}

/**
 * Is the compta détaillée still the sum of the two containers the money is in?
 *
 *     compta détaillée = compte bancaire + caisse
 *
 * Almost every ledger line lands on exactly one side, decided by its payment
 * method: `ESPECES` is caisse, everything else (VIREMENT, LYDIA, SUMUP, CARTE
 * and REEQUILIBRAGE, which is how the opening balance is entered) is bank. So
 * the identity is not an accounting convention to be maintained by hand, it is
 * a sum that either comes out or points at what is missing.
 *
 * `DEPOT_ESPECES` is the exception and the only two-sided line: cash walked to
 * the bank leaves the caisse and arrives on the statement, so it counts on both
 * sides with opposite signs and nets to zero on the total.
 *
 * `transferts` is what is left of the adjustment that used to carry those
 * deposits, back when they had no ledger line at all (migration 0101). It now
 * covers only the hand-entered `BANQUE` movements that predate 0106, and it is
 * scoped to `source_type IS NULL` so a deposit is never corrected twice. It
 * nets to zero across the two sides, which is why the TOTAL écart is correct
 * with or without it, and why only the per-side figures need it. Those per-side
 * figures are the point: an écart of 12 EUR on a total is a month of searching,
 * an écart of 12 EUR on the caisse alone is somebody's hand-typed movement.
 *
 * A non-zero bank écart mid-month is usually honest: a Lydia or SumUp payout
 * sits in the ledger on the day of the sale and reaches the statement days
 * later. That is why the treasurer controls at month end.
 */
@Injectable()
export class LedgerControlService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /**
   * The solde bancaire either side of a period, so an exported month opens on
   * what the account held and closes on what it holds. The compta side,
   * espèces held out: the same figure as Compta détaillée's month line. Not
   * additive with a bilan's net: espèces are in the net and not in the bank.
   */
  async bankAround(
    range: { from?: string; to?: string },
    books: TreasuryScope,
  ): Promise<{ openingBank: BankBalance | null; closingBank: BankBalance }> {
    const at = async (date: string): Promise<BankBalance> => ({
      date,
      balance: (await this.compute(date, books)).banque.compta,
    });
    const [openingBank, closingBank] = await Promise.all([
      range.from ? at(addDays(range.from, -1)) : null,
      at(range.to ?? toIsoDate(new Date())),
    ]);
    return { openingBank, closingBank };
  }

  async compute(date: string, books: TreasuryScope): Promise<LedgerControl> {
    const [ledger] = await this.db
      .select({
        caisse: sql<string>`COALESCE(SUM(
          CASE WHEN ${transactions.paymentMethod} = 'ESPECES'
               THEN CASE WHEN ${transactions.direction} = 'INCOME'
                         THEN ${transactions.amount}::numeric
                         ELSE -${transactions.amount}::numeric END
               -- The one line that counts on BOTH sides, with opposite signs.
               -- It is stated from the bank's point of view, so a deposit
               -- (INCOME) is what LEAVES the caisse.
               WHEN ${transactions.paymentMethod} = 'DEPOT_ESPECES'
               THEN CASE WHEN ${transactions.direction} = 'INCOME'
                         THEN -${transactions.amount}::numeric
                         ELSE ${transactions.amount}::numeric END
               ELSE 0 END
        ), 0)::text`,
        // The complement of the line above, and deliberately the same CASE the
        // "Solde bancaire" column on Compta détaillée already cumulates, so the
        // column and this screen can never disagree about which side a line is
        // on.
        banque: sql<string>`COALESCE(SUM(
          CASE WHEN ${transactions.paymentMethod} = 'ESPECES' THEN 0
               WHEN ${transactions.direction} = 'INCOME'
               THEN ${transactions.amount}::numeric
               ELSE -${transactions.amount}::numeric END
        ), 0)::text`,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.ownerOrgId, books),
          isNull(transactions.deletedAt),
          lte(transactions.date, date),
        ),
      );

    const [bank] = await this.db
      .select({
        net: sql<string>`COALESCE(SUM(
          CASE WHEN ${bankEntries.direction} = 'INCOME'
               THEN ${bankEntries.amount}::numeric
               ELSE -${bankEntries.amount}::numeric END
        ), 0)::text`,
      })
      .from(bankEntries)
      .where(
        and(
          eq(bankEntries.ownerOrgId, books),
          isNull(bankEntries.deletedAt),
          lte(bankEntries.date, date),
        ),
      );

    // The statement's own starting point. Falls to 0 for books that have never
    // configured one, which shows up as a bank écart rather than being hidden.
    const [config] = await this.db
      .select({ opening: bankAccountConfig.openingBalance })
      .from(bankAccountConfig)
      .where(eq(bankAccountConfig.ownerOrgId, books))
      .limit(1);

    const [cash] = await this.db
      .select({
        net: sql<string>`COALESCE(SUM(
          ${cashMovements.amountIn}::numeric - ${cashMovements.amountOut}::numeric
        ), 0)::text`,
        // Positive when cash has left the caisse for the bank, which is the
        // direction that needs adding back to the caisse and taking off the
        // bank to compare either side against the ledger.
        //
        // ONLY the movements with no ledger line behind them, which since
        // migration 0106 means the ones entered by hand before DEPOT_ESPECES
        // existed. A transfer that HAS a ledger line is already carried by the
        // two `ledger` sums above, and adding it here too would correct each
        // side twice and invent an écart of exactly twice the deposit.
        transferts: sql<string>`COALESCE(SUM(
          CASE WHEN ${cashMovements.type} = 'BANQUE' AND ${cashMovements.sourceType} IS NULL
               THEN ${cashMovements.amountOut}::numeric - ${cashMovements.amountIn}::numeric
               ELSE 0 END
        ), 0)::text`,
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
          lte(cashMovements.date, date),
        ),
      );

    const transferts = Number(cash.transferts);
    const banque = side(
      Number(ledger.banque),
      transferts,
      Number(config?.opening ?? 0) + Number(bank.net),
    );
    const caisse = side(Number(ledger.caisse), -transferts, Number(cash.net));

    return {
      date,
      banque,
      caisse,
      // Summed from the two sides rather than recomputed, so a total can never
      // disagree with the halves the treasurer is reading it from.
      total: {
        compta: money(Number(banque.compta) + Number(caisse.compta)),
        transferts: money(0),
        reel: money(Number(banque.reel) + Number(caisse.reel)),
        ecart: money(Number(banque.ecart) + Number(caisse.ecart)),
      },
    };
  }
}

function side(compta: number, transferts: number, reel: number): ControlSide {
  return {
    compta: money(compta),
    transferts: money(transferts),
    reel: money(reel),
    ecart: money(compta + transferts - reel),
  };
}

/** Two decimals, and -0 normalised to 0 so a square side never reads "-0,00". */
function money(value: number): string {
  return (Object.is(value, -0) ? 0 : Number(value.toFixed(2))).toFixed(2);
}
