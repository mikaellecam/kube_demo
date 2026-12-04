import { Inject, Injectable, Logger } from "@nestjs/common";
import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { spendingEntities } from "@modules/organizations/entities/spending-entity.schema";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { cotisants } from "@modules/cotisants/entities/cotisant.schema";
import { cotisationUpgrades } from "@modules/cotisants/entities/cotisation-upgrade.schema";
import { students } from "@modules/students/entities/student.schema";
import { appSettings } from "@modules/settings/entities/app-settings.schema";
import { reconciliations } from "@modules/treasury/bank-entries/entities/bank-entry.schema";
import { transactions } from "../entities/transaction.schema";
import {
  COTISATION_BATCH_SOURCE,
  COTISATION_REFUND_SOURCE,
  cotisationBatches,
  type CotisationBatch,
} from "../entities/cotisation-batch.schema";
import { PaymentMethod, TransactionDirection, TransactionStatus } from "../dto/transaction.dto";
import { TransactionCashLegService } from "./transaction-cash-leg.service";

/** The `cotisant_payment_method` enum, as Drizzle types the column. */
type CotisantPaymentMethod = CotisationBatch["paymentMethod"];

/** The AD_HOC spending entity every cotisation batch is attributed to. */
const COTISATION_ENTITY_NAME = "Cotisations BDE";

/**
 * `cotisation_batches.locked_reason` for the two states where the batch's
 * ledger line is gone. Both mean the same thing operationally: this batch can
 * never be recomputed into anything visible again, so it must release its
 * (day, method) slot and let the next payment open a fresh one. Migration 0107
 * writes the same strings when it repairs the rows that predate this.
 */
const LOCK_LINE_ARCHIVED = "line-archived";
const LOCK_LINE_MISSING = "line-missing";

/** Cotisation payment methods that have no transaction equivalent. */
const PAYMENT_METHOD_MAP: Record<string, PaymentMethod> = {
  CARTE: PaymentMethod.CARTE,
  VIREMENT: PaymentMethod.VIREMENT,
  LYDIA: PaymentMethod.LYDIA,
  SUMUP: PaymentMethod.SUMUP,
  ESPECES: PaymentMethod.ESPECES,
  // `OTHER` has no counterpart in the transaction enum; VIREMENT is the least
  // wrong bucket and the batch label still names the real method.
  OTHER: PaymentMethod.VIREMENT,
};

const METHOD_LABEL: Record<string, string> = {
  CARTE: "carte",
  VIREMENT: "virement",
  LYDIA: "Lydia",
  SUMUP: "SumUp",
  ESPECES: "espèces",
  OTHER: "autre",
};

/**
 * Owns the compta détaillée line behind a day's cotisations.
 *
 * This is the ONLY writer of a batch's amount. `CotisantsService` just emits
 * events; everything about how cotisations roll up into the ledger lives here.
 *
 * A batch is *open* while `lockedAt IS NULL`, and is recomputed from its member
 * cotisations on every add and archive. It locks as soon as the treasurer has
 * verified or reconciled its ledger line, because silently changing the amount
 * of a row somebody has already ticked off against the bank statement corrupts
 * the reconciliation. After that, later payments open a new batch and archived
 * cotisations post a compensating expense: a reconciled entry is reversed,
 * never edited.
 */
@Injectable()
export class CotisationBatchesService {
  private readonly logger = new Logger(CotisationBatchesService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly orgs: OrganizationsService,
    private readonly cashLeg: TransactionCashLegService,
  ) {}

  /** Configured cotisation prices, falling back to the documented defaults. */
  async prices(): Promise<{ full: string; demi: string }> {
    const [row] = await this.db
      .select({
        full: appSettings.cotisationPriceFull,
        demi: appSettings.cotisationPriceDemi,
      })
      .from(appSettings)
      .limit(1);
    return { full: row?.full ?? "20.00", demi: row?.demi ?? "10.00" };
  }

  /** Price for a cotisation type. `DEMI` is half; anything else is the full rate. */
  async priceFor(cotisationType: string | null | undefined): Promise<string> {
    const { full, demi } = await this.prices();
    return cotisationType === "DEMI" ? demi : full;
  }

  /**
   * Roll a newly recorded cotisation into its batch.
   *
   * Returns the batch's transaction id so the caller can write it back onto the
   * cotisation, or null when the payment cannot be batched (no payment method,
   * so there is no bank-side counterpart to reconcile against).
   */
  async claimBatch(input: {
    cotisantId: string;
    paidAt: Date;
    paymentMethod: string | null;
    amount: string | null;
  }): Promise<{ batchId: string; transactionId: string } | null> {
    if (!input.paymentMethod || !input.amount) {
      this.logger.warn(
        `Cotisation ${input.cotisantId} has no payment method or amount, not batched`,
      );
      return null;
    }

    const batch = await this.openBatch(this.parisDate(input.paidAt), input.paymentMethod);
    if (!batch.transactionId) return null;
    return { batchId: batch.id, transactionId: batch.transactionId };
  }

  /**
   * Remove an archived cotisation's weight from its batch.
   *
   * An open batch simply shrinks. A locked one is left alone and a compensating
   * EXPENSE is posted instead, so the reconciled line keeps the amount the
   * treasurer matched against the statement.
   */
  async removeCotisation(input: {
    cotisantId: string;
    batchId: string | null;
    amount: string | null;
    claimantLabel: string;
  }): Promise<void> {
    if (!input.batchId) return;

    const [batch] = await this.db
      .select()
      .from(cotisationBatches)
      .where(eq(cotisationBatches.id, input.batchId))
      .limit(1);
    if (!batch) return;

    // Settle the lock FIRST. The lock is lazy, so a batch whose line the
    // treasurer verified an hour ago still has `lockedAt IS NULL` until
    // something touches it. Recomputing first would overwrite the verified
    // amount and only then notice it should not have.
    if (await this.settleLock(batch)) {
      await this.postRefund(batch, input);
      return;
    }
    await this.recompute(batch.id);
  }

  /**
   * Freeze a batch if its ledger line has been verified or reconciled.
   *
   * Returns whether the batch is (now) closed to further change. This is the
   * single place the open/locked decision is made, so the add and remove paths
   * cannot disagree about it.
   */
  private async settleLock(batch: CotisationBatch): Promise<boolean> {
    if (batch.lockedAt) return true;

    // No line at all: the FK's `onDelete: "set null"` nulled the column when
    // somebody deleted the transaction row outright. This batch can never
    // produce a ledger line again, so it must not keep the open slot. It used
    // to return false here, which sent `openBatch` back with an unusable batch
    // and made `claimBatch` answer null: the payment was recorded with no batch
    // and no line, and nothing logged it.
    const reason = batch.transactionId
      ? await this.lockReason(this.db, batch.transactionId)
      : LOCK_LINE_MISSING;
    if (!reason) return false;

    await this.db
      .update(cotisationBatches)
      .set({ lockedAt: new Date(), lockedReason: reason, updatedAt: new Date() })
      .where(eq(cotisationBatches.id, batch.id));
    return true;
  }

  /**
   * Has this batch's ledger line been settled by the treasurer (verified, or
   * matched to a bank entry)? A settled batch is no longer a stand affair:
   * unwinding one of its cotisations posts a compensating expense into accounts
   * somebody has already signed off.
   *
   * READ ONLY, deliberately, unlike `settleLock`. This answers a permission
   * question, and a REFUSED request must not change anything. Persisting
   * `lockedAt` here would free the `cotisation_batches_open_uniq` slot, so a
   * staffer who clicks archive on a verified row, is told no, and walks away
   * would have permanently split the rest of that day's takings into a second
   * batch and a second ledger line.
   *
   * The TOCTOU against the write that follows is benign: `removeCotisation`
   * re-settles the lock itself, and both outcomes it can then take (shrink an
   * open batch, or post a compensating expense) are ledger-correct.
   */
  async isBatchSettled(batchId: string | null): Promise<boolean> {
    if (!batchId) return false;
    return (await this.settledBatchIds([batchId])).has(batchId);
  }

  /**
   * Which of these batches are settled, in one query.
   *
   * The single-batch probe above delegates here so the authorization check and
   * the dashboard's per-row hint can never drift apart.
   *
   * A batch counts as settled when it is already frozen, or when its ledger
   * line has been verified or reconciled — and also when that line has gone
   * missing or been archived. `lockReason` addresses the transaction by id with
   * no `deletedAt` filter, so without that last case a batch whose line the
   * treasurer deleted would read as open and keep accepting changes that
   * rewrite a tombstone.
   */
  async settledBatchIds(batchIds: string[]): Promise<Set<string>> {
    const ids = [...new Set(batchIds)];
    if (ids.length === 0) return new Set();

    const rows = await this.db
      .selectDistinct({ id: cotisationBatches.id })
      .from(cotisationBatches)
      // Both joins are deliberately unfiltered. An archived ledger line is not
      // noise to be excluded here, it is itself a reason to call the batch
      // settled, so it has to survive the join and be read in the WHERE below.
      // `reconciliations` has no soft-delete column at all (it cascades), which
      // is why this matches `lockReason` exactly.
      .leftJoin(transactions, eq(transactions.id, cotisationBatches.transactionId))
      .leftJoin(reconciliations, eq(reconciliations.transactionId, cotisationBatches.transactionId))
      .where(
        and(
          inArray(cotisationBatches.id, ids),
          or(
            isNotNull(cotisationBatches.lockedAt),
            isNull(cotisationBatches.transactionId),
            isNull(transactions.id),
            isNotNull(transactions.deletedAt),
            eq(transactions.verified, true),
            isNotNull(reconciliations.id),
          ),
        ),
      );

    return new Set(rows.map((r) => r.id));
  }

  /**
   * Everyone whose cotisation rolled into a ledger line, for the batch drawer.
   *
   * `annulled` are the payments still counted in a frozen line's amount and
   * "N x" label but archived since, each reversed by its own compensating
   * expense. Without them the drawer listed 11 people under a "12 x" line and
   * the treasurer went looking for a way to make the line say 11 (2026-10-07).
   * Found through the refund rather than by comparing `archivedAt` with
   * `lockedAt`: the lock is lazy, so the archive that freezes the batch is
   * stamped a few milliseconds BEFORE `lockedAt`. A refund the treasurer has
   * since archived still shows, flagged, because the line still counts it.
   *
   * Returns empty lists for any transaction that is not a cotisation batch,
   * so the caller can render the drawer without first asking what kind of row
   * it is looking at.
   */
  async listForTransaction(transactionId: string): Promise<{
    batch: { id: string; batchDate: string; paymentMethod: string; lockedAt: Date | null } | null;
    cotisations: BatchMember[];
    annulled: (BatchMember & {
      annulledAt: Date;
      refund: { date: string; archivedAt: Date | null };
    })[];
  }> {
    const [batch] = await this.db
      .select()
      .from(cotisationBatches)
      .where(
        and(
          eq(cotisationBatches.transactionId, transactionId),
          isNull(cotisationBatches.deletedAt),
        ),
      )
      .limit(1);
    if (!batch) return { batch: null, cotisations: [], annulled: [] };

    const person = {
      firstName: students.firstName,
      lastName: students.lastName,
      promotion: students.promotion,
      cotisationType: cotisants.cotisationType,
    };
    const annulment = {
      annulledAt: cotisants.archivedAt,
      refundDate: transactions.date,
      refundArchivedAt: transactions.deletedAt,
    };
    const refundOf = (id: typeof cotisants.id | typeof cotisationUpgrades.id) =>
      and(eq(transactions.sourceType, COTISATION_REFUND_SOURCE), eq(transactions.sourceId, id));
    const [paid, upgrades, paidAnnulled, upgradesAnnulled] = await Promise.all([
      this.db
        .select({ id: cotisants.id, ...person, amount: cotisants.amount, paidAt: cotisants.paidAt })
        .from(cotisants)
        .innerJoin(students, eq(students.id, cotisants.studentId))
        .where(and(eq(cotisants.batchId, batch.id), isNull(cotisants.archivedAt))),
      this.db
        .select({
          id: cotisationUpgrades.id,
          ...person,
          amount: cotisationUpgrades.amount,
          paidAt: cotisationUpgrades.paidAt,
          kind: cotisationUpgrades.kind,
        })
        .from(cotisationUpgrades)
        .innerJoin(cotisants, eq(cotisants.id, cotisationUpgrades.cotisantId))
        .innerJoin(students, eq(students.id, cotisants.studentId))
        .where(and(eq(cotisationUpgrades.batchId, batch.id), isNull(cotisants.archivedAt))),
      this.db
        .select({
          id: cotisants.id,
          ...person,
          amount: cotisants.amount,
          paidAt: cotisants.paidAt,
          ...annulment,
        })
        .from(cotisants)
        .innerJoin(students, eq(students.id, cotisants.studentId))
        .innerJoin(transactions, refundOf(cotisants.id))
        .where(and(eq(cotisants.batchId, batch.id), isNotNull(cotisants.archivedAt))),
      // A further payment's refund is keyed on its own id, see `CotisantsService.archive`.
      this.db
        .select({
          id: cotisationUpgrades.id,
          ...person,
          amount: cotisationUpgrades.amount,
          paidAt: cotisationUpgrades.paidAt,
          kind: cotisationUpgrades.kind,
          ...annulment,
        })
        .from(cotisationUpgrades)
        .innerJoin(cotisants, eq(cotisants.id, cotisationUpgrades.cotisantId))
        .innerJoin(students, eq(students.id, cotisants.studentId))
        .innerJoin(transactions, refundOf(cotisationUpgrades.id))
        .where(and(eq(cotisationUpgrades.batchId, batch.id), isNotNull(cotisants.archivedAt))),
    ]);
    const rows = [...paid.map((r) => ({ ...r, kind: "COTISATION" as const })), ...upgrades].sort(
      byName,
    );
    const annulled = [
      ...paidAnnulled.map((r) => ({ ...r, kind: "COTISATION" as const })),
      ...upgradesAnnulled,
    ]
      .sort(byName)
      .map(({ annulledAt, refundDate, refundArchivedAt, ...member }) => ({
        ...member,
        // Non-null by the WHERE; Drizzle types the column as nullable.
        annulledAt: annulledAt!,
        refund: { date: refundDate, archivedAt: refundArchivedAt },
      }));

    return {
      batch: {
        id: batch.id,
        batchDate: batch.batchDate,
        paymentMethod: batch.paymentMethod,
        lockedAt: batch.lockedAt,
      },
      cotisations: rows,
      annulled,
    };
  }

  /* ── internals ─────────────────────────────────────────────────────────── */

  /**
   * The calendar day in Europe/Paris.
   *
   * `cotisants.paidAt` is a `timestamptz` and `transactions.date` is a bare
   * `date`. Formatting through UTC would put a 23:30 payment on tomorrow's
   * batch, where it would never line up with the bank.
   */
  private parisDate(instant: Date): string {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Paris",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(instant);
  }

  /**
   * Find or create the open batch for a (day, method), together with its ledger
   * line. Races are settled by `cotisation_batches_open_uniq`: the loser catches
   * 23505 and re-reads the winner's row.
   */
  private async openBatch(batchDate: string, paymentMethod: string): Promise<CotisationBatch> {
    const existing = await this.findOpenBatch(batchDate, paymentMethod);
    // A batch verified since the last payment still reads as open until
    // something settles it. Settling here means a late payment starts a fresh
    // batch instead of attaching to a line the treasurer has already ticked off
    // and then being silently excluded from its total.
    if (existing && !(await this.settleLock(existing))) return existing;

    const spendingEntityId = await this.resolveCotisationEntity();
    const umbrellaOrgId = await this.orgs.umbrellaOrgId();
    try {
      return await this.db.transaction(async (tx) => {
        const [batch] = await tx
          .insert(cotisationBatches)
          .values({ batchDate, paymentMethod: paymentMethod as CotisantPaymentMethod })
          .returning();

        const [transaction] = await tx
          .insert(transactions)
          .values({
            // Cotisations are collected by the BDE, so the day's ledger line is
            // always on the BDE's books.
            ownerOrgId: umbrellaOrgId,
            date: batchDate,
            spendingEntityId,
            label: this.label(batchDate, paymentMethod, 0),
            direction: TransactionDirection.INCOME,
            amount: "0.00",
            paymentMethod: PAYMENT_METHOD_MAP[paymentMethod] ?? PaymentMethod.VIREMENT,
            status: TransactionStatus.COMPLETED,
            sourceType: COTISATION_BATCH_SOURCE,
            sourceId: batch.id,
            createdBy: "system:cotisations",
          })
          .returning();

        const [linked] = await tx
          .update(cotisationBatches)
          .set({ transactionId: transaction.id, updatedAt: new Date() })
          .where(eq(cotisationBatches.id, batch.id))
          .returning();
        return linked;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const winner = await this.findOpenBatch(batchDate, paymentMethod);
        if (winner) return winner;
      }
      throw err;
    }
  }

  private async findOpenBatch(
    batchDate: string,
    paymentMethod: string,
  ): Promise<CotisationBatch | null> {
    const [row] = await this.db
      .select()
      .from(cotisationBatches)
      .where(
        and(
          eq(cotisationBatches.batchDate, batchDate),
          eq(cotisationBatches.paymentMethod, paymentMethod as CotisantPaymentMethod),
          isNull(cotisationBatches.lockedAt),
          isNull(cotisationBatches.deletedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /**
   * Recompute a batch's ledger line from its live members, then lock it if the
   * treasurer has since verified or reconciled it, or retire it once it has no
   * members left.
   *
   * Called by the listener AFTER it has linked the cotisation, because the sum
   * reads `cotisants.batch_id`.
   *
   * The sum is done in SQL. Adding decimal strings in JS would drift, and this
   * is money.
   */
  async recompute(batchId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Serialises two people paying at the stand at the same instant.
      const [batch] = await tx
        .select()
        .from(cotisationBatches)
        .where(eq(cotisationBatches.id, batchId))
        .for("update")
        .limit(1);
      if (!batch || batch.lockedAt || !batch.transactionId) return;

      // Re-checked inside the row lock: `settleLock` ran outside this
      // transaction, so this is the last chance to notice a concurrent verify
      // before overwriting an amount somebody has matched to the bank.
      const reason = await this.lockReason(tx, batch.transactionId);
      if (reason) {
        await tx
          .update(cotisationBatches)
          .set({ lockedAt: new Date(), lockedReason: reason, updatedAt: new Date() })
          .where(eq(cotisationBatches.id, batchId));
        return;
      }

      // Members are live cotisations and the further payments of live
      // cotisations (top-ups and double payments): each is a payment of its own
      // day, so it sits in that day's batch, not in the one its cotisation was
      // first paid into.
      const {
        rows: [totals],
      } = await tx.execute<{ total: string; count: number }>(sql`
        SELECT COALESCE(SUM(amount), 0)::text AS total, COUNT(*)::int AS count FROM (
          SELECT ${cotisants.amount}::numeric AS amount FROM ${cotisants}
          WHERE ${cotisants.batchId} = ${batchId} AND ${cotisants.archivedAt} IS NULL
          UNION ALL
          SELECT ${cotisationUpgrades.amount}::numeric FROM ${cotisationUpgrades}
          JOIN ${cotisants} ON ${cotisants.id} = ${cotisationUpgrades.cotisantId}
          WHERE ${cotisationUpgrades.batchId} = ${batchId} AND ${cotisants.archivedAt} IS NULL
        ) AS members`);

      // An emptied batch retires rather than lingering as a "0 x" line at 0,00
      // (GENERAL-137): its last cotisation was archived or moved to another
      // day. The line is archived, so the cash leg below drops its caisse
      // movement, and the batch locks as `line-archived`, the same state
      // `settleLock` gives an orphan, so the (day, method) slot frees and the
      // next payment for that day opens a fresh batch.
      // ponytail: a payment claimed into this batch but not yet attached when
      // it empties lands in a locked batch, the same window a concurrent verify
      // already has. Fold the attach into this transaction if it ever bites.
      const emptied = totals.count === 0;
      const [line] = await tx
        .update(transactions)
        .set({
          amount: totals.total,
          label: this.label(batch.batchDate, batch.paymentMethod, totals.count),
          updatedAt: new Date(),
          ...(emptied ? { deletedAt: new Date() } : {}),
        })
        .where(eq(transactions.id, batch.transactionId))
        .returning();
      if (emptied) {
        await tx
          .update(cotisationBatches)
          .set({ lockedAt: new Date(), lockedReason: LOCK_LINE_ARCHIVED, updatedAt: new Date() })
          .where(eq(cotisationBatches.id, batchId));
      }

      // The batch's ledger line is a ledger line like any other, so the shared
      // cash leg carries it. This used to be a private `syncCashLeg` keyed on
      // the batch id, which is why a cash cotisation credited the caisse and a
      // cash line typed by hand did not.
      await this.cashLeg.sync(tx, line);
    });
  }

  /**
   * Why this batch should stop changing: the treasurer has ticked the line as
   * verified, matched it to a bank entry, or the line is no longer there at
   * all. Checked here rather than by listening to `ReconciliationsService`,
   * which would couple the modules for no gain.
   *
   * The two "no longer there" cases are the ones that used to lose money, and
   * they are the same two `settledBatchIds` has always counted. This function
   * did not, and it is the one that decides whether a NEW payment joins the
   * batch, so the two disagreed about the same row: the probe said "settled,
   * refuse the archive" while this said "open, come on in".
   *
   * Concretely, with an archived line: nothing frees the
   * `cotisation_batches_open_uniq` slot for that (day, method), so every later
   * cotisation attaches to a tombstone and `recompute` rewrites the amount of a
   * row that is filtered out of the ledger, the Bilan and the contrôle. Found in
   * production on 2026-09-21, 18 cotisations and 300 EUR invisible. Repaired by
   * migration 0107.
   */
  private async lockReason(tx: Database, transactionId: string): Promise<string | null> {
    const [row] = await tx
      .select({ verified: transactions.verified, deletedAt: transactions.deletedAt })
      .from(transactions)
      .where(eq(transactions.id, transactionId))
      .limit(1);
    // Deliberately no `deletedAt` filter on the select above: an archived line
    // has to be SEEN here to be reported, not filtered into "no reason".
    if (!row) return LOCK_LINE_MISSING;
    if (row.deletedAt) return LOCK_LINE_ARCHIVED;
    if (row.verified) return "verified";

    const [match] = await tx
      .select({ id: reconciliations.id })
      .from(reconciliations)
      .where(eq(reconciliations.transactionId, transactionId))
      .limit(1);
    return match ? "reconciled" : null;
  }

  /**
   * Compensating expense for a cotisation archived out of a locked batch.
   *
   * Idempotent through the existing `transactions_source_uniq` index on
   * (sourceType, sourceId), keyed on the cotisation rather than the batch: one
   * refund per archived cotisation.
   */
  private async postRefund(
    batch: CotisationBatch,
    input: { cotisantId: string; amount: string | null; claimantLabel: string },
  ): Promise<void> {
    if (!input.amount) return;
    const spendingEntityId = await this.resolveCotisationEntity();
    try {
      const [line] = await this.db
        .insert(transactions)
        .values({
          // Compensating expense against the same books the takings went into.
          ownerOrgId: await this.orgs.umbrellaOrgId(),
          date: this.parisDate(new Date()),
          spendingEntityId,
          label: `Annulation cotisation, ${input.claimantLabel}`,
          direction: TransactionDirection.EXPENSE,
          amount: input.amount,
          paymentMethod: PAYMENT_METHOD_MAP[batch.paymentMethod] ?? PaymentMethod.VIREMENT,
          status: TransactionStatus.COMPLETED,
          sourceType: COTISATION_REFUND_SOURCE,
          sourceId: input.cotisantId,
          createdBy: "system:cotisations",
        })
        .returning();
      // Takes the banknotes back out of the caisse when the reversed cotisation
      // was paid in cash. `recompute` bails on a locked batch, which is exactly
      // when a refund is posted, so without this the register would keep
      // crediting money that was handed back.
      await this.cashLeg.sync(this.db, line);
    } catch (err) {
      // Already compensated by an earlier delivery of the same event.
      if (!isUniqueViolation(err)) throw err;
    }
  }

  /**
   * The AD_HOC entity every cotisation batch is attributed to, created on first
   * use under the BDE umbrella org.
   *
   * Resolved with an explicit `deletedAt IS NULL` select before inserting: the
   * uniqueness index is partial on `deleted_at IS NULL`, so a plain
   * `onConflictDoNothing` against an archived entity would quietly fork a second
   * one instead of reusing it.
   */
  private async resolveCotisationEntity(): Promise<string | null> {
    const [umbrella] = await this.db
      .select({ id: organizations.id })
      .from(organizations)
      .where(and(eq(organizations.type, "UMBRELLA"), isNull(organizations.deletedAt)))
      .limit(1);
    if (!umbrella) {
      this.logger.warn("No UMBRELLA organization, cotisation batch left unattributed");
      return null;
    }

    const [existing] = await this.db
      .select({ id: spendingEntities.id })
      .from(spendingEntities)
      .where(
        and(
          eq(spendingEntities.parentOrgId, umbrella.id),
          eq(spendingEntities.name, COTISATION_ENTITY_NAME),
          isNull(spendingEntities.deletedAt),
        ),
      )
      .limit(1);
    if (existing) return existing.id;

    try {
      const [row] = await this.db
        .insert(spendingEntities)
        .values({ name: COTISATION_ENTITY_NAME, kind: "AD_HOC", parentOrgId: umbrella.id })
        .returning({ id: spendingEntities.id });
      return row.id;
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [row] = await this.db
          .select({ id: spendingEntities.id })
          .from(spendingEntities)
          .where(
            and(
              eq(spendingEntities.parentOrgId, umbrella.id),
              eq(spendingEntities.name, COTISATION_ENTITY_NAME),
              isNull(spendingEntities.deletedAt),
            ),
          )
          .limit(1);
        return row?.id ?? null;
      }
      throw err;
    }
  }

  private label(batchDate: string, paymentMethod: string, count: number): string {
    const method = METHOD_LABEL[paymentMethod] ?? paymentMethod.toLowerCase();
    return `Cotisations BDE, ${count} x ${method}`;
  }
}

/** One payment in a batch drawer: a cotisation paid that day, or a top-up. */
interface BatchMember {
  id: string;
  firstName: string;
  lastName: string;
  promotion: string | null;
  cotisationType: string | null;
  amount: string | null;
  paidAt: Date;
  /**
   * What was paid that day: a cotisation, a demi-to-full top-up, or a double
   * payment on a cotisation already held (GENERAL-141).
   */
  kind: "COTISATION" | "UPGRADE" | "DOUBLON";
}

function byName(a: BatchMember, b: BatchMember): number {
  return a.lastName.localeCompare(b.lastName, "fr") || a.firstName.localeCompare(b.firstName, "fr");
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}
