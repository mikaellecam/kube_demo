import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
} from "@nestjs/common";
import { and, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import type { AuthenticatedUser } from "@common/auth/types";
import {
  PermanencesService,
  type SessionRow,
} from "@modules/permanences/services/permanences.service";
import { canReopenPermanenceSession } from "@modules/permanences/services/permanence-session";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { transactions } from "../entities/transaction.schema";
import { PERMANENCE_BATCH_SOURCE, permanenceBatches } from "../entities/permanence-batch.schema";
import { PaymentMethod, TransactionDirection, TransactionStatus } from "../dto/transaction.dto";
import { TransactionCashLegService } from "./transaction-cash-leg.service";

const METHOD_LABEL: Record<string, string> = {
  ESPECES: "espèces",
  LYDIA: "Lydia",
  SUMUP: "SumUp",
  CARTE: "carte",
  VIREMENT: "virement",
};

export interface ImportResult {
  /** One per payment method present in the session. */
  lines: { paymentMethod: string; amount: string; count: number; transactionId: string }[];
  /**
   * A caisse movement was written for the cash part.
   *
   * Now simply "the session took cash": the caisse leg is written by the shared
   * `TransactionCashLegService` and can no longer be skipped. It used to be
   * conditional on a global register setting, and the companion flag
   * `cashPendingManualEntry` existed to tell the treasurer that the cash had
   * reached compta but not the caisse. There is no such state any more.
   */
  cashMovementCreated: boolean;
}

/**
 * Brings a closed permanence session into compta détaillée.
 *
 * Owns `permanence_batches` and the `transactions` / `cash_movements` rows that
 * come out of a permanence. The permanences module owns the stand's own tables
 * and is called back into for `markImported` / `clearImported`, the same shape
 * as `CotisationPaidListener` calling `CotisantsService.attachBatch`.
 *
 * Unlike cotisations there is no listener and no recompute: a session is
 * immutable once closed, so the treasurer pulls it in deliberately and the
 * amounts never move underneath the line afterwards.
 */
@Injectable()
export class PermanenceImportService {
  private readonly logger = new Logger(PermanenceImportService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly permanences: PermanencesService,
    private readonly organizations: OrganizationsService,
    private readonly cashLeg: TransactionCashLegService,
  ) {}

  /**
   * Sessions waiting to be brought into the ledger.
   *
   * `listPendingImport` settles stale sessions first, and this is the call site
   * that makes the lazy auto-close real: every other one is permanence staff,
   * and the whole premise is that they have gone home without closing anything.
   */
  async queue(): Promise<SessionRow[]> {
    return this.permanences.listPendingImport();
  }

  /**
   * Write one ledger line per payment method in the session.
   *
   * One line per method because `transactions.payment_method` is a single NOT
   * NULL enum and a day's takings mix cash with Lydia and SumUp, which arrive
   * separately and reconcile separately.
   */
  async importSession(
    sessionId: string,
    input: { spendingEntityId: string },
    user: AuthenticatedUser,
  ): Promise<ImportResult> {
    const session = await this.permanences.sessionForImport(sessionId);
    if (!session.closedAt) {
      throw new BadRequestException("Ferme la permanence avant de la passer en comptabilité.");
    }
    if (session.importedAt) {
      throw new BadRequestException("Cette permanence est déjà passée en comptabilité.");
    }

    const payments = await this.permanences.paymentsForImport(sessionId);
    if (payments.length === 0) {
      throw new BadRequestException("Cette permanence ne contient aucun paiement.");
    }

    // Keyed by the enum rather than by a bare string, so the ESPECES comparison
    // below is a real enum comparison and cannot silently stop matching.
    const byMethod = new Map<PaymentMethod, { total: number; count: number }>();
    for (const p of payments) {
      const method = p.paymentMethod as PaymentMethod;
      const bucket = byMethod.get(method) ?? { total: 0, count: 0 };
      // Summed in cents, then rendered once. Adding decimal strings as floats
      // drifts, and this is money.
      bucket.total += Math.round(Number(p.amount) * 100);
      bucket.count += 1;
      byMethod.set(method, bucket);
    }

    // `closedAt` rather than today: the line has to sit on the day the money was
    // taken, or it never matches the bank.
    const date = this.parisDate(session.closedAt);

    const umbrellaOrgId = await this.organizations.umbrellaOrgId();

    const result = await this.db.transaction(async (tx) => {
      const lines: ImportResult["lines"] = [];
      let cashMovementCreated = false;

      for (const [method, { total, count }] of byMethod) {
        const amount = (total / 100).toFixed(2);
        const label = `Permanence ${session.eventTitle}, ${count} x ${METHOD_LABEL[method] ?? method.toLowerCase()}`;

        const [batch] = await tx
          .insert(permanenceBatches)
          .values({ sessionId, paymentMethod: method })
          .returning();

        const [transaction] = await tx
          .insert(transactions)
          .values({
            // A permanence stand collects for the BDE, so its takings land on
            // the BDE's books.
            ownerOrgId: umbrellaOrgId,
            date,
            spendingEntityId: input.spendingEntityId,
            label,
            direction: TransactionDirection.INCOME,
            amount,
            paymentMethod: method,
            status: TransactionStatus.COMPLETED,
            sourceType: PERMANENCE_BATCH_SOURCE,
            sourceId: batch.id,
            createdBy: "system:permanence",
          })
          .returning();

        await tx
          .update(permanenceBatches)
          .set({ transactionId: transaction.id, updatedAt: new Date() })
          .where(eq(permanenceBatches.id, batch.id));

        await this.cashLeg.sync(tx, transaction);
        if (method === PaymentMethod.ESPECES) cashMovementCreated = true;

        lines.push({
          paymentMethod: method,
          amount,
          count,
          transactionId: transaction.id,
        });
      }

      return { lines, cashMovementCreated };
    });

    await this.permanences.markImported(sessionId, user.sub);
    this.logger.log(
      `Permanence session ${sessionId} imported as ${result.lines.length} ledger line(s)`,
    );
    return result;
  }

  /**
   * Take a session back out of the ledger so a payment inside it can be fixed.
   *
   * Without this a mistyped amount is unfixable from either end:
   * `assertDerivedFieldsUntouched` locks amount, date, method and direction on
   * any row carrying a `sourceType`, and the session itself refuses edits while
   * it is imported.
   *
   * A soft delete rather than a compensating entry, which is only possible
   * because the batch rows carry the `sourceId`: re-importing mints fresh batch
   * ids and therefore fresh `transactions_source_uniq` keys. That index has no
   * `deleted_at` clause, so reusing the session id as the key would burn it here
   * permanently.
   */
  async unwindImport(sessionId: string, actor: AuthenticatedUser): Promise<{ removed: number }> {
    const session = await this.permanences.sessionForImport(sessionId);
    if (!session.importedAt) {
      throw new BadRequestException("Cette permanence n'est pas passée en comptabilité.");
    }
    if (!canReopenPermanenceSession(actor, true)) {
      throw new ForbiddenException(
        "Seul le trésorier ou le BDI peut annuler un import en comptabilité.",
      );
    }

    const now = new Date();
    const removed = await this.db.transaction(async (tx) => {
      const batches = await tx
        .select({ id: permanenceBatches.id, transactionId: permanenceBatches.transactionId })
        .from(permanenceBatches)
        .where(
          and(eq(permanenceBatches.sessionId, sessionId), isNull(permanenceBatches.deletedAt)),
        );

      for (const batch of batches) {
        if (batch.transactionId) {
          const [line] = await tx
            .update(transactions)
            .set({ deletedAt: now, updatedAt: now })
            .where(eq(transactions.id, batch.transactionId))
            .returning();
          // The caisse movement hangs off the ledger line, not off the batch,
          // so archiving the line is what takes the cash back out. This used to
          // be a second hand-written UPDATE keyed on the batch id.
          await this.cashLeg.sync(tx, line);
        }
        await tx
          .update(permanenceBatches)
          .set({ deletedAt: now, updatedAt: now })
          .where(eq(permanenceBatches.id, batch.id));
      }
      return batches.length;
    });

    await this.permanences.clearImported(sessionId);
    this.logger.log(`Permanence session ${sessionId} unwound, ${removed} ledger line(s) removed`);
    return { removed };
  }

  /**
   * The calendar day in Europe/Paris. `closedAt` is a timestamptz and
   * `transactions.date` is a bare date, so the zone is stated rather than
   * inherited: without it a session closed at 23:30 lands on tomorrow's line and
   * never matches the bank.
   */
  private parisDate(instant: Date): string {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Paris",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(instant);
  }
}
