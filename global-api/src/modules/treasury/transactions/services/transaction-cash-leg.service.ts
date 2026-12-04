import { Inject, Injectable } from "@nestjs/common";
import { and, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { cashMovements } from "@modules/treasury/cash/entities/cash.schema";
import { ensureCashRegister } from "@modules/treasury/cash/services/cash.service";
import type { Transaction } from "../entities/transaction.schema";
import { isLedgerTransfer } from "../dto/transaction.dto";
import type { TreasuryScope } from "@modules/treasury/scope";

/** `cash_movements.sourceType` for the caisse leg of a compta détaillée line. */
export const TRANSACTION_CASH_SOURCE = "TRANSACTION";

/**
 * The caisse leg of a compta détaillée line.
 *
 * ONE rule, applied everywhere a ledger row is written: a line that touches the
 * caisse owns exactly one `cash_movements` row, and no other line owns any.
 * Create it, change its amount, switch it to VIREMENT, archive it, and the
 * caisse follows. Two payment methods touch it, in opposite senses: `ESPECES`
 * (the money is in the drawer) and `DEPOT_ESPECES` (the money is leaving it for
 * the bank, or arriving from it). That is what makes
 *
 *     compta détaillée = compte bancaire + caisse
 *
 * hold at every date instead of being something a treasurer re-derives by hand
 * once a month.
 *
 * This replaces two hand-rolled copies of the same idea, one in
 * `CotisationBatchesService` and one in `PermanenceImportService`, each of which
 * knew about its own source type and nothing else. Cotisation and permanence
 * rows are ledger rows like any other, so they need no special case here: what
 * `sourceType` still decides is the movement's display type, nothing more.
 *
 * Idempotent through the partial unique index `cash_movements_source_uniq` on
 * (source_type, source_id). That index is scoped to `deleted_at IS NULL`, so
 * archiving a line frees its key and re-creating one works, unlike
 * `transactions_source_uniq`, which burns its key permanently.
 */
@Injectable()
export class TransactionCashLegService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /**
   * Bring the caisse into line with one ledger row.
   *
   * `tx` is the caller's transaction handle where there is one, so the ledger
   * write and its caisse leg commit together or not at all. Passing `this.db`
   * is correct for the paths that have no surrounding transaction.
   *
   * Which caisse is never a question: a set of books has one, created here on
   * the first euro that goes into it.
   */
  async sync(tx: Database, transaction: Transaction): Promise<void> {
    const [mirrored] = await tx
      .select({ id: cashMovements.id, cashRegisterId: cashMovements.cashRegisterId })
      .from(cashMovements)
      .where(
        and(
          eq(cashMovements.sourceType, TRANSACTION_CASH_SOURCE),
          eq(cashMovements.sourceId, transaction.id),
          isNull(cashMovements.deletedAt),
        ),
      )
      .limit(1);

    const transfer = isLedgerTransfer(transaction.paymentMethod);
    const isCash =
      (transaction.paymentMethod === "ESPECES" || transfer) && transaction.deletedAt === null;

    if (!isCash) {
      // Covers three cases with one branch: the line was archived, its payment
      // method moved off cash, or it never was cash and there is nothing to
      // do. Soft delete, like every other write against this table, so the
      // movement keeps its date and stays visible in the audit trail.
      if (mirrored) {
        await tx
          .update(cashMovements)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(eq(cashMovements.id, mirrored.id));
      }
      return;
    }

    // An ESPECES line's caisse leg FOLLOWS its direction: a cash recette puts
    // banknotes in the drawer. A transfer's leg is the OPPOSITE, because the
    // line is stated from the bank's point of view: a deposit is a recette on
    // the statement and the same euros leaving the caisse. Getting this
    // backwards moves the caisse the wrong way by twice the amount.
    const cashIn = (transaction.direction === "INCOME") !== transfer;
    const values = {
      date: transaction.date,
      description: transaction.label,
      type: movementType(transaction),
      amountIn: cashIn ? transaction.amount : "0",
      amountOut: cashIn ? "0" : transaction.amount,
    };

    if (mirrored) {
      await tx
        .update(cashMovements)
        .set({
          ...values,
          updatedAt: new Date(),
          updatedBy: transaction.updatedBy ?? transaction.createdBy,
        })
        .where(eq(cashMovements.id, mirrored.id));
      return;
    }

    const target = await ensureCashRegister(tx, transaction.ownerOrgId as TreasuryScope);
    try {
      await tx.insert(cashMovements).values({
        ...values,
        cashRegisterId: target,
        createdBy: transaction.updatedBy ?? transaction.createdBy,
        sourceType: TRANSACTION_CASH_SOURCE,
        sourceId: transaction.id,
      });
    } catch (err) {
      // A concurrent delivery of the same write got there first. The index did
      // its job; the row it created carries the same values this one would.
      if (!isUniqueViolation(err)) throw err;
    }
  }
}

/**
 * Display type for the movement.
 *
 * Purely cosmetic with one exception: `BANQUE` is what the contrôle screen's
 * `transferts` column counts. It used to be the one type this function never
 * returned, because a deposit had no ledger line at all; now a DEPOT_ESPECES
 * line produces one. The contrôle screen tells the two apart by `source_type`
 * rather than by this, precisely so the display stays a display.
 */
function movementType(transaction: Transaction) {
  if (isLedgerTransfer(transaction.paymentMethod)) return "BANQUE" as const;
  if (transaction.sourceType?.startsWith("COTISATION")) return "COTISATION" as const;
  if (transaction.sourceType?.startsWith("PERMANENCE")) return "PERMANENCE" as const;
  return transaction.direction === "INCOME" ? ("DEPOSIT" as const) : ("WITHDRAWAL" as const);
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}
