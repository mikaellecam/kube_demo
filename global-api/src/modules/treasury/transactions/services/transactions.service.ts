import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, gte, ilike, isNull, lte, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { FilesService } from "@common/files/files.service";
import {
  transactions,
  transactionAttachments,
  type Transaction,
  type TransactionAttachment,
} from "../entities/transaction.schema";
import {
  COTISATION_BATCH_SOURCE,
  COTISATION_REFUND_SOURCE,
} from "../entities/cotisation-batch.schema";
import { RECONCILIATION_TOLERANCE } from "@modules/treasury/bank-entries/entities/bank-entry.schema";
import type { ReconciliationStatus } from "@modules/treasury/bank-entries/dto/bank-entry.dto";
import { spendingEntities } from "@modules/organizations/entities/spending-entity.schema";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { MandateService } from "@common/mandate/mandate.service";
import {
  CreateTransactionDto,
  isLedgerTransfer,
  PaymentMethod,
  TransactionDirection,
  TransactionListRow,
  TransactionQueryDto,
  TransactionStatus,
  TransactionSummary,
  UpdateTransactionDto,
} from "../dto/transaction.dto";
import type { AuthenticatedUser } from "@common/auth/types";
import type { PaginatedResult } from "@common/dto/pagination.dto";
import { bdeScope, type TreasuryScope } from "@modules/treasury/scope";
import { TransactionCashLegService } from "./transaction-cash-leg.service";

/** Payload accepted by `createFromExpenseReport`. */
export interface AutoExpenseFromNdf {
  ndfId: string;
  ndfNumber: string;
  amount: number;
  /** Real organization that the NDF charges (NDF.submittedForOrgId). */
  submittedForOrgId: string | null;
  /**
   * The line the NDF was imputed to. NULL on NDFs predating migration 0109,
   * which fall back to the charged org's ORG_LINE.
   */
  spendingEntityId: string | null;
  /** Whose books pay it (NDF.ownerOrgId). The BDE's, unless an association pays its own. */
  ownerOrgId: string;
  claimantFullName: string;
  approvedAt: Date;
  createdBy: string;
}

/** `source_type` marking a ledger row auto-created from an A&C treasury request. */
export const TREASURY_REQUEST_SOURCE = "TREASURY_REQUEST";

/** Payload accepted by `createFromTreasuryRequest` (approved income declaration). */
export interface AutoIncomeFromRequest {
  requestId: string;
  /** The declaring A&C — used to fall back to its ORG_LINE spending entity. */
  orgId: string;
  spendingEntityId: string | null;
  label: string;
  amount: number;
  /** Date the money was received (YYYY-MM-DD). */
  occurredOn: string;
  paymentMethod: string | null;
  createdBy: string;
}

/** One month of aggregated income/expense, for the treasury trend chart. */
export interface MonthlySummaryPoint {
  /** "YYYY-MM". */
  month: string;
  income: string;
  expense: string;
}

/*
  The rapprochement side of one ledger line, as four fragments the filter, the
  status column and the linked-operations column all read from.

  Written once because they have to agree: `?reconciled=false` and the tick the
  treasurer sees on the same row are the same question, and a copy of this SQL
  that drifted would show a green tick on a line the drawer still offers.

  EXPLAINED is not a bare EXISTS: a link carries an optional partial `amount`,
  so a line can be half explained, and half explained still owes work. Summed as
  magnitudes, unlike the bank side which sums signed: there the question is "do
  these rows, of either direction, net to what the bank moved", here it is "how
  much of this one row has been consumed".

  The `bank_entries` join is load-bearing. A `reconciliations` row outlives the
  soft delete of its bank entry, so without it an archived statement line would
  go on consuming its ledger rows and hide them from every future rapprochement,
  with nothing on screen to say why. Mirror of the `t.deleted_at IS NULL` the
  bank side already applies to the other end.
*/
const LINKED_ROWS = sql`
  FROM "reconciliations" r
  JOIN "bank_entries" be ON be."id" = r."bank_entry_id" AND be."deleted_at" IS NULL
  WHERE r."transaction_id" = ${transactions.id}`;

const EXPLAINED = sql`(SELECT COALESCE(SUM(COALESCE(r."amount", ${transactions.amount})::numeric), 0) ${LINKED_ROWS})`;

const LINK_COUNT = sql`(SELECT count(*)::int ${LINKED_ROWS})`;

export const SETTLED = sql`${EXPLAINED} >= ${transactions.amount}::numeric - ${RECONCILIATION_TOLERANCE}`;

/** NONE / PARTIAL / COMPLETE, the three states the bank side already shows. */
export const RECONCILIATION_STATUS = sql`CASE
  WHEN ${LINK_COUNT} = 0 THEN 'NONE'
  WHEN ${SETTLED} THEN 'COMPLETE'
  ELSE 'PARTIAL'
END`;

/**
 * Which bank movements explain this line, for the "Opération bancaire" column
 * and the rapprochement panel the ledger row opens.
 *
 * An array rather than a single row: a line settled across two statements has
 * two, and a treasurer chasing a 5 EUR gap needs to see both. `'[]'` rather
 * than NULL so the client never has to special-case "not linked".
 *
 * `reconciliationId` is what makes the panel able to DÉLIER without a round
 * trip of its own: the link row's id travels with the movement it created, so
 * the ledger side needs no endpoint of its own to undo one.
 */
const LINKED_BANK_ENTRIES = sql`(SELECT COALESCE(
  json_agg(json_build_object(
             'reconciliationId', r."id",
             'id', be."id",
             'date', be."date",
             'label', be."label",
             -- ::text on both, or json_build_object hands back a NUMBER and this
             -- one field stops matching the string amounts the rest of the API
             -- speaks, silently, only for linked rows.
             'amount', be."amount"::text,
             'direction', be."direction",
             'linkAmount', r."amount"::text)
           ORDER BY be."date", be."id"),
  '[]'::json) ${LINKED_ROWS})`;

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}

@Injectable()
export class TransactionsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly files: FilesService,
    private readonly organizations: OrganizationsService,
    private readonly mandate: MandateService,
    private readonly cashLeg: TransactionCashLegService,
  ) {}

  /**
   * Every filter a ledger query understands, as one WHERE.
   *
   * Shared by `list` and `summary` so the table and the figures above it can
   * never disagree about what a filter means.
   */
  private async ledgerFilters(
    query: TransactionQueryDto,
    books: TreasuryScope,
  ): Promise<{ where: SQL; mandateYear: string | null }> {
    const conditions: SQL[] = [eq(transactions.ownerOrgId, books), isNull(transactions.deletedAt)];

    // A mandate is a date window, and which window depends on whose books
    // these are: the BDE's follow the mandate itself (15 Feb → 14 Feb), an
    // association's follow its exercice comptable (1 Sept → 31 Aug) under the
    // same year label. Resolved here rather than client-side so one convention
    // governs the ledger, the Bilan and the mandate report alike.
    //
    // By window, not by `currentBdeMandate`: that label only rolls over in
    // August so the outgoing team can keep closing its books, which would leave
    // everything entered between 15 February and then outside every period.
    let mandateYear: string | null = null;
    if (query.currentMandate) {
      const umbrella = await this.organizations.umbrellaOrgId();
      const ownBooks = books !== umbrella;
      mandateYear = ownBooks ? this.mandate.exerciceYearOn() : this.mandate.mandateYearOn();
      const window = ownBooks
        ? this.mandate.exerciceWindow(mandateYear)
        : this.mandate.mandateWindow(mandateYear);
      conditions.push(gte(transactions.date, window.from), lte(transactions.date, window.to));
    }

    if (query.from) conditions.push(gte(transactions.date, query.from));
    if (query.to) conditions.push(lte(transactions.date, query.to));
    if (query.spendingEntityId) {
      conditions.push(eq(transactions.spendingEntityId, query.spendingEntityId));
    }
    if (query.direction) conditions.push(eq(transactions.direction, query.direction));
    if (query.paymentMethod) {
      conditions.push(eq(transactions.paymentMethod, query.paymentMethod));
    }
    if (query.verified !== undefined) conditions.push(eq(transactions.verified, query.verified));

    if (query.reconciled !== undefined) {
      conditions.push(query.reconciled ? SETTLED : sql`NOT (${SETTLED})`);
    }
    if (query.status) conditions.push(eq(transactions.status, query.status));
    if (query.search) conditions.push(ilike(transactions.label, `%${query.search}%`));
    if (query.sourceType) conditions.push(eq(transactions.sourceType, query.sourceType));
    return { where: and(...conditions)!, mandateYear };
  }

  /**
   * Every ledger line in a date window, unpaginated, for the bank statement
   * import preview to say "this movement already looks recorded".
   *
   * Separate from `list` on purpose. `list` is paginated at 500 (`@Max` on
   * PaginationQueryDto) and computes a running balance with a window function,
   * neither of which a bulk in-memory match wants. It lives here rather than in
   * the bank-entries service because `transactions` is this module's table and
   * only this module reads it directly (CLAUDE.md, Module Ownership).
   *
   * Informational only: nothing downstream creates a `reconciliations` row from
   * what this returns.
   */
  async listForBankMatching(
    books: TreasuryScope,
    from: string,
    to: string,
  ): Promise<
    { id: string; date: string; label: string; amount: string; direction: TransactionDirection }[]
  > {
    const rows = await this.db
      .select({
        id: transactions.id,
        date: transactions.date,
        label: transactions.label,
        amount: transactions.amount,
        direction: transactions.direction,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.ownerOrgId, books),
          isNull(transactions.deletedAt),
          gte(transactions.date, from),
          lte(transactions.date, to),
        ),
      );
    // Drizzle types the column as the raw string union; the rest of the module
    // speaks the enum, and comparing the two trips no-unsafe-enum-comparison.
    return rows.map((r) => ({ ...r, direction: r.direction as TransactionDirection }));
  }

  /**
   * List transactions with filters + pagination. Includes a server-computed
   * `runningBalance` per row, cumulated over the entire non-deleted ledger
   * ordered by (date asc, created_at asc) — Excel "Solde" semantics.
   */
  async list(
    query: TransactionQueryDto,
    books: TreasuryScope,
  ): Promise<PaginatedResult<TransactionListRow>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const offset = (page - 1) * limit;

    const { where } = await this.ledgerFilters(query, books);

    // Window function computed alongside the column selection, then ORDER BY
    // + LIMIT applied. PostgreSQL evaluates window functions after WHERE but
    // before ORDER BY/LIMIT, so the running balance reflects the *filtered*
    // set (e.g. when filtering by spending entity, the balance is the
    // cumulative sum of that entity's rows). Unfiltered views show the global
    // ledger balance — which matches the Excel "Solde" column behaviour.
    const rowsResult = await this.db.execute<{
      id: string;
      date: string;
      cashed_date: string | null;
      spending_entity_id: string | null;
      spending_entity_name: string | null;
      label: string;
      direction: TransactionDirection;
      amount: string;
      payment_method: PaymentMethod;
      status: TransactionStatus;
      receipt_reference: string | null;
      verified: boolean;
      remarks: string | null;
      source_type: string | null;
      source_id: string | null;
      created_at: Date;
      updated_at: Date;
      running_balance: string;
      bank_balance: string;
      reconciliation_status: ReconciliationStatus;
      bank_entries: TransactionListRow["bankEntries"];
      created_by_name: string | null;
      updated_by_name: string | null;
    }>(sql`
      -- ROWS, not the default RANGE. A RANGE frame ends at CURRENT ROW plus
      -- every PEER, and created_at defaults to now(), which in Postgres is the
      -- TRANSACTION start time. permanence-import.service.ts writes one ledger
      -- line per payment method inside a single db.transaction, all on the
      -- session date, so those lines were peers and every one of them showed
      -- the group total instead of a running balance. id is the final
      -- tiebreaker, so the order is total and pagination over same-dated rows
      -- cannot repeat or skip one.
      SELECT
        ${transactions}.*,
        -- Banque + caisse. A DEPOT_ESPECES line contributes 0: it moves money
        -- between the two containers, so the total it sums is unchanged by it.
        -- Counting it would drift this column up by every deposit.
        SUM(
          CASE WHEN ${transactions.paymentMethod} = 'DEPOT_ESPECES' THEN 0
               WHEN ${transactions.direction} = 'INCOME'
               THEN ${transactions.amount}::numeric
               ELSE -${transactions.amount}::numeric
          END
        ) OVER ledger AS running_balance,
        -- The same cumulation with cash held out, so the row can be read
        -- straight against the LCL statement: espèces stay in the caisse until
        -- somebody physically deposits them, and never hit the account.
        -- DEPOT_ESPECES is deliberately NOT held out here, and that is the
        -- whole point of it: the deposit is the moment those espèces reach the
        -- account, so it counts with its own direction like any bank line.
        SUM(
          CASE WHEN ${transactions.paymentMethod} = 'ESPECES' THEN 0
               WHEN ${transactions.direction} = 'INCOME'
               THEN ${transactions.amount}::numeric
               ELSE -${transactions.amount}::numeric
          END
        ) OVER ledger AS bank_balance,
        -- Which statement lines, if any, already explain this row. The Excel
        -- never had this: a treasurer chasing what is left to rapprocher had to
        -- read the bank side and cross it off by hand.
        ${RECONCILIATION_STATUS} AS reconciliation_status,
        ${LINKED_BANK_ENTRIES} AS bank_entries,
        "creator"."name" AS created_by_name,
        "editor"."name" AS updated_by_name,
        "entity"."name" AS spending_entity_name
      FROM ${transactions}
      LEFT JOIN "user" AS "creator" ON "creator"."id" = ${transactions.createdBy}
      LEFT JOIN "user" AS "editor" ON "editor"."id" = ${transactions.updatedBy}
      -- No deleted_at predicate on purpose: archiving a spending entity leaves
      -- it on every transaction already attributed to it, so last year's rows
      -- must keep showing the name they were filed under.
      LEFT JOIN ${spendingEntities} AS "entity" ON "entity"."id" = ${transactions.spendingEntityId}
      WHERE ${where}
      -- Named once so the two cumulations cannot drift apart: they must walk
      -- the ledger in the same order or the columns stop lining up.
      WINDOW ledger AS (
        ORDER BY ${transactions.date} ASC, ${transactions.createdAt} ASC, ${transactions.id} ASC
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
      )
      ORDER BY ${transactions.date} DESC, ${transactions.createdAt} DESC, ${transactions.id} DESC
      LIMIT ${limit} OFFSET ${offset}
    `);

    const totalRows = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(transactions)
      .where(where);
    const total = totalRows[0]?.count ?? 0;

    const data: TransactionListRow[] = rowsResult.rows.map((r) => ({
      id: r.id,
      date: r.date,
      cashedDate: r.cashed_date,
      spendingEntityId: r.spending_entity_id,
      spendingEntityName: r.spending_entity_name,
      label: r.label,
      direction: r.direction,
      amount: r.amount,
      paymentMethod: r.payment_method,
      status: r.status,
      receiptReference: r.receipt_reference,
      verified: r.verified,
      remarks: r.remarks,
      sourceType: r.source_type,
      sourceId: r.source_id,
      // db.execute() raw rows may return timestamps as Date or string
      // depending on runtime. Normalize via Date constructor.
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
      runningBalance: r.running_balance,
      bankBalance: r.bank_balance,
      reconciliationStatus: r.reconciliation_status,
      bankEntries: r.bank_entries ?? [],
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

  /**
   * Aggregate totals matching the given filter. Used by the dashboard's
   * summary cards (Total Recettes / Total Dépenses / Solde).
   */
  async summary(query: TransactionQueryDto, books: TreasuryScope): Promise<TransactionSummary> {
    const { where, mandateYear } = await this.ledgerFilters(query, books);

    const [agg] = await this.db
      .select({
        totalIncome: sql<string>`COALESCE(SUM(CASE WHEN ${transactions.direction} = 'INCOME' AND ${transactions.paymentMethod} <> 'DEPOT_ESPECES' THEN ${transactions.amount}::numeric ELSE 0 END), 0)::text`,
        totalExpense: sql<string>`COALESCE(SUM(CASE WHEN ${transactions.direction} = 'EXPENSE' AND ${transactions.paymentMethod} <> 'DEPOT_ESPECES' THEN ${transactions.amount}::numeric ELSE 0 END), 0)::text`,
        // `count` still counts them: the cards sit above a table the deposits
        // are visible in, and a count that disagreed with the rows on screen
        // would read as a bug rather than as an accounting rule.
        count: sql<number>`count(*)::int`,
      })
      .from(transactions)
      .where(where);

    const income = Number(agg?.totalIncome ?? "0");
    const expense = Number(agg?.totalExpense ?? "0");
    return {
      totalIncome: (agg?.totalIncome ?? "0").toString(),
      totalExpense: (agg?.totalExpense ?? "0").toString(),
      balance: (income - expense).toFixed(2),
      count: agg?.count ?? 0,
      mandateYear,
    };
  }

  /**
   * Monthly income/expense totals (oldest → newest) for the treasury dashboard
   * trend chart. Honors the same date/scope filters as summary().
   */
  async monthlySeries(
    query: TransactionQueryDto,
    books: TreasuryScope,
  ): Promise<MonthlySummaryPoint[]> {
    const conditions: SQL[] = [eq(transactions.ownerOrgId, books), isNull(transactions.deletedAt)];
    if (query.from) conditions.push(gte(transactions.date, query.from));
    if (query.to) conditions.push(lte(transactions.date, query.to));
    if (query.spendingEntityId) {
      conditions.push(eq(transactions.spendingEntityId, query.spendingEntityId));
    }

    const monthExpr = sql<string>`to_char(${transactions.date}, 'YYYY-MM')`;
    const rows = await this.db
      .select({
        month: monthExpr,
        // Transfers held out, as in `summary`: a month with a big cash deposit
        // is not a month with a big recette, and the trend chart is read as
        // activity.
        income: sql<string>`COALESCE(SUM(CASE WHEN ${transactions.direction} = 'INCOME' AND ${transactions.paymentMethod} <> 'DEPOT_ESPECES' THEN ${transactions.amount}::numeric ELSE 0 END), 0)::text`,
        expense: sql<string>`COALESCE(SUM(CASE WHEN ${transactions.direction} = 'EXPENSE' AND ${transactions.paymentMethod} <> 'DEPOT_ESPECES' THEN ${transactions.amount}::numeric ELSE 0 END), 0)::text`,
      })
      .from(transactions)
      .where(and(...conditions))
      .groupBy(monthExpr)
      .orderBy(asc(monthExpr));

    return rows;
  }

  async findById(id: string, books: TreasuryScope): Promise<Transaction> {
    const [row] = await this.db
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.id, id),
          eq(transactions.ownerOrgId, books),
          isNull(transactions.deletedAt),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException(`Transaction ${id} not found`);
    return row;
  }

  async create(
    dto: CreateTransactionDto,
    user: AuthenticatedUser,
    books: TreasuryScope,
  ): Promise<Transaction> {
    // A transfer is not spending, so it carries no entity and there is nothing
    // to validate. Forced to null rather than 400d on a supplied one: the field
    // is simply meaningless here, and rejecting it would make switching an
    // existing line to DEPOT_ESPECES a two-step edit.
    const transfer = isLedgerTransfer(dto.paymentMethod);
    const spendingEntityId = transfer ? null : (dto.spendingEntityId ?? null);
    if (spendingEntityId) await this.assertSpendingEntityUsable(spendingEntityId, books);
    // One transaction around both writes: a ledger line that touches the caisse
    // and its caisse movement are the same fact recorded twice, so they commit
    // together or the books are out by that amount until somebody notices.
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(transactions)
        .values({
          ownerOrgId: books,
          date: dto.date,
          cashedDate: dto.cashedDate ?? null,
          spendingEntityId,
          label: dto.label,
          direction: dto.direction,
          amount: dto.amount.toFixed(2),
          paymentMethod: dto.paymentMethod,
          // No form sends a status any more (GENERAL-114): a line on the ledger
          // is done. The column stays for the rows that predate that.
          status: dto.status ?? TransactionStatus.COMPLETED,
          receiptReference: dto.receiptReference ?? null,
          verified: dto.verified ?? false,
          remarks: dto.remarks ?? null,
          createdBy: user.sub,
        })
        .returning();
      await this.cashLeg.sync(tx, row);
      return row;
    });
  }

  async update(
    id: string,
    dto: UpdateTransactionDto,
    user: AuthenticatedUser,
    books: TreasuryScope,
  ): Promise<Transaction> {
    const existing = await this.findById(id, books);

    this.assertDerivedFieldsUntouched(existing, dto);

    // The method this line will have AFTER the edit, which is the one being set
    // or, when the edit does not touch it, the one it already has.
    const transfer = isLedgerTransfer(dto.paymentMethod ?? existing.paymentMethod);
    if (!transfer && dto.spendingEntityId !== undefined) {
      await this.assertSpendingEntityUsable(dto.spendingEntityId, books);
    }

    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(transactions)
        .set({
          ...(dto.date !== undefined && { date: dto.date }),
          ...(dto.cashedDate !== undefined && { cashedDate: dto.cashedDate || null }),
          // Turning a line into a transfer drops its entity, so a row that was
          // spending cannot keep an analytic attribution it no longer has and
          // then reappear in the Bilan with a stale one.
          ...(transfer
            ? { spendingEntityId: null }
            : dto.spendingEntityId !== undefined && {
                spendingEntityId: dto.spendingEntityId,
              }),
          ...(dto.label !== undefined && { label: dto.label }),
          ...(dto.direction !== undefined && { direction: dto.direction }),
          ...(dto.amount !== undefined && { amount: dto.amount.toFixed(2) }),
          ...(dto.paymentMethod !== undefined && { paymentMethod: dto.paymentMethod }),
          ...(dto.status !== undefined && { status: dto.status }),
          ...(dto.receiptReference !== undefined && {
            receiptReference: dto.receiptReference || null,
          }),
          ...(dto.verified !== undefined && { verified: dto.verified }),
          ...(dto.remarks !== undefined && { remarks: dto.remarks || null }),
          updatedAt: new Date(),
          updatedBy: user.sub,
        })
        .where(
          and(
            eq(transactions.id, id),
            eq(transactions.ownerOrgId, books),
            isNull(transactions.deletedAt),
          ),
        )
        .returning();
      // Covers every direction at once: cash edited, cash turned into a
      // virement (movement archived), a virement turned into cash (movement
      // created), and a plain remark edit (nothing happens).
      await this.cashLeg.sync(tx, row);
      return row;
    });
  }

  /**
   * Archive a ledger line.
   *
   * A cotisation batch line is refused, because it is not a line: it is the
   * live SUM of the cotisations pointing at its batch, and the batch is what
   * holds the open `(day, method)` slot. Archiving it from this side left the
   * batch open with its line invisible, so every later cotisation for that day
   * attached to a tombstone and its money vanished from the ledger, the Bilan
   * and the contrôle, silently. That happened on 2026-09-21: 18 cotisations,
   * 300 EUR. `lockReason` now notices the state and stops reusing the batch,
   * but the honest fix is not to let the ledger delete a row it only displays.
   *
   * The correct path already exists and is the one the refusal names: archive
   * the cotisations, which shrinks an open batch or posts a compensating
   * expense on a settled one.
   *
   * That compensating expense is refused too. It is the one record of the
   * refund that is tied to the cotisation, and deleting it by hand was the
   * coin-flip of 2026-10-07: the same 20 EUR refund had also been typed by
   * hand, and dropping either line balanced the books only because the other
   * one existed. With no hand-typed twin, the same click leaves the ledger
   * 20 EUR high. Its date and method are restatable instead, see
   * `assertDerivedFieldsUntouched`, so it can be matched to the real refund.
   */
  async archive(id: string, books: TreasuryScope, actorId: string): Promise<Transaction> {
    const existing = await this.findById(id, books);
    if (existing.sourceType === COTISATION_BATCH_SOURCE) {
      throw new BadRequestException(
        "Cette ligne est le total des cotisations du jour, elle ne peut pas être supprimée ici. Archive les cotisations concernées dans le registre des cotisants.",
      );
    }
    if (existing.sourceType === COTISATION_REFUND_SOURCE) {
      throw new BadRequestException(
        "Cette ligne annule une cotisation archivée, elle ne peut pas être supprimée. Si le remboursement a aussi été saisi à la main, supprime cette saisie-là et rapproche le virement avec cette ligne.",
      );
    }
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(transactions)
        .set({
          deletedAt: new Date(),
          updatedAt: new Date(),
          updatedBy: actorId,
        })
        .where(and(eq(transactions.id, id), eq(transactions.ownerOrgId, books)))
        .returning();
      // `row` carries the `deletedAt` just written, which is what tells the
      // cash leg to archive the movement with it.
      await this.cashLeg.sync(tx, row);
      return row;
    });
  }

  async toggleVerified(
    id: string,
    verified: boolean,
    books: TreasuryScope,
    actorId: string,
  ): Promise<Transaction> {
    await this.findById(id, books);
    const [row] = await this.db
      .update(transactions)
      .set({ verified, updatedAt: new Date(), updatedBy: actorId })
      .where(and(eq(transactions.id, id), eq(transactions.ownerOrgId, books)))
      .returning();
    return row;
  }

  /**
   * Attach one or more receipt files to a transaction. Bytes are persisted to
   * disk under uploads/transactions/<id>/ and one metadata row is recorded per
   * file. Mirrors the NDF attachment flow.
   */
  async addAttachments(
    transactionId: string,
    files: Express.Multer.File[],
    books: TreasuryScope,
  ): Promise<TransactionAttachment[]> {
    if (files.length === 0) {
      throw new BadRequestException("No files provided");
    }
    await this.findById(transactionId, books); // 404s if missing, archived, or other books
    const stored = await Promise.all(
      files.map((f) => this.files.saveFile(`transactions/${transactionId}`, f, "document")),
    );
    return this.db
      .insert(transactionAttachments)
      .values(
        stored.map((s) => ({
          transactionId,
          filename: s.originalName,
          mimeType: s.mimeType,
          filePath: s.relativePath,
        })),
      )
      .returning();
  }

  /** List a transaction's attachment metadata (oldest first). */
  async listAttachments(
    transactionId: string,
    books: TreasuryScope,
  ): Promise<TransactionAttachment[]> {
    await this.findById(transactionId, books);
    return this.db
      .select()
      .from(transactionAttachments)
      .where(eq(transactionAttachments.transactionId, transactionId))
      .orderBy(asc(transactionAttachments.createdAt));
  }

  /** Fetch a single attachment row, scoped to its parent transaction. */
  async findAttachment(
    transactionId: string,
    attachmentId: string,
    books: TreasuryScope,
  ): Promise<TransactionAttachment> {
    // Gate on the parent first: an attachment id guessed from another set of
    // books must 404 rather than stream a justificatif.
    await this.findById(transactionId, books);
    const [row] = await this.db
      .select()
      .from(transactionAttachments)
      .where(
        and(
          eq(transactionAttachments.id, attachmentId),
          eq(transactionAttachments.transactionId, transactionId),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException(`Attachment ${attachmentId} not found`);
    return row;
  }

  /**
   * Called by the `treasury.expense-report.approved` event listener. Creates
   * the EXPENSE transaction that mirrors the approved NDF in Compta détaillée.
   * Idempotent via the unique partial index on (source_type, source_id) added
   * in migration 0028 — re-firing the event returns the existing row.
   *
   * The spending entity is derived from the NDF's `submittedForOrgId`
   * (ORG_LINE), so the Bilan correctly attributes the spend to the right org.
   */
  async createFromExpenseReport(payload: AutoExpenseFromNdf): Promise<Transaction | null> {
    // The NDF decided this at submission: the BDE's books, unless an
    // association reimburses its own member out of its own account. Read, not
    // re-derived, so the expense cannot land on different books from the ODR.
    const books = payload.ownerOrgId as TreasuryScope;
    // Idempotency check: if we already created the transaction, return it.
    const [existing] = await this.db
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.ownerOrgId, books),
          eq(transactions.sourceType, "EXPENSE_REPORT"),
          eq(transactions.sourceId, payload.ndfId),
          isNull(transactions.deletedAt),
        ),
      )
      .limit(1);
    if (existing) return existing;

    // The submitter named the line, so use it. The ORG_LINE fallback is only
    // for pre-0109 NDFs, which carry an org and no entity.
    const spendingEntityId =
      payload.spendingEntityId ?? (await this.resolveOrgLineEntity(payload.submittedForOrgId));

    try {
      const [row] = await this.db
        .insert(transactions)
        .values({
          // Migration 0092: every NDF today is reimbursed out of the BDE's
          // account. When an association validates its own NDFs the payload
          // will carry the owner and this reads it instead.
          ownerOrgId: books,
          date: payload.approvedAt.toISOString().slice(0, 10),
          spendingEntityId,
          label: `NDF ${payload.ndfNumber} — ${payload.claimantFullName}`,
          direction: TransactionDirection.EXPENSE,
          amount: payload.amount.toFixed(2),
          paymentMethod: PaymentMethod.VIREMENT,
          status: TransactionStatus.PENDING,
          sourceType: "EXPENSE_REPORT",
          sourceId: payload.ndfId,
          createdBy: payload.createdBy,
        })
        .returning();
      return row;
    } catch (err) {
      // Unique-violation = a parallel event already inserted the row; refetch.
      if (isUniqueViolation(err)) {
        const [row] = await this.db
          .select()
          .from(transactions)
          .where(
            and(
              eq(transactions.ownerOrgId, books),
              eq(transactions.sourceType, "EXPENSE_REPORT"),
              eq(transactions.sourceId, payload.ndfId),
            ),
          )
          .limit(1);
        return row ?? null;
      }
      throw err;
    }
  }

  /**
   * Mark the auto-EXPENSE transaction for a given NDF as COMPLETED + verified.
   * Returns the updated row, or null if the auto-transaction doesn't exist
   * (e.g. NDF approved before Sprint 5).
   */
  async completeExpenseReportTransaction(
    ndfId: string,
    cashedDate: Date,
    books: TreasuryScope,
  ): Promise<Transaction | null> {
    const [existing] = await this.db
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(
          eq(transactions.ownerOrgId, books),
          eq(transactions.sourceType, "EXPENSE_REPORT"),
          eq(transactions.sourceId, ndfId),
          isNull(transactions.deletedAt),
        ),
      )
      .limit(1);
    if (!existing) return null;
    const [row] = await this.db
      .update(transactions)
      .set({
        status: TransactionStatus.COMPLETED,
        verified: true,
        cashedDate: cashedDate.toISOString().slice(0, 10),
        updatedAt: new Date(),
      })
      .where(and(eq(transactions.id, existing.id), eq(transactions.ownerOrgId, books)))
      .returning();
    return row ?? null;
  }

  /** Look up the ORG_LINE spending entity for an org, returning null if missing. */
  /**
   * Called by the `treasury.request.approved` listener for an approved A&C
   * income declaration. Idempotent through the same (source_type, source_id)
   * unique index as the NDF path.
   *
   * Created PENDING and unverified rather than COMPLETED: the club is asserting
   * it received the money, which is not the same as the BDE having seen it land.
   * The treasurer reconciles it against the bank like any other entry.
   */
  async createFromTreasuryRequest(payload: AutoIncomeFromRequest): Promise<Transaction | null> {
    // Every one of these paths posts to the BDE's ledger today: an NDF is
    // reimbursed from the BDE account, and an approved income declaration means
    // the BDE received money on a club's behalf. Resolved once so the insert and
    // its idempotency lookups cannot drift apart.
    const books = bdeScope(await this.organizations.umbrellaOrgId());
    const [existing] = await this.db
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.ownerOrgId, books),
          eq(transactions.sourceType, TREASURY_REQUEST_SOURCE),
          eq(transactions.sourceId, payload.requestId),
          isNull(transactions.deletedAt),
        ),
      )
      .limit(1);
    if (existing) return existing;

    // Fall back to the org's own ORG_LINE when the club didn't pick a line, so
    // the income still attributes to them in the Bilan instead of floating free.
    const spendingEntityId =
      payload.spendingEntityId ?? (await this.resolveOrgLineEntity(payload.orgId));

    try {
      const [row] = await this.db
        .insert(transactions)
        .values({
          // Always the BDE's books, and it stays that way: an approved income
          // declaration means the BDE received money on a club's behalf. An
          // association's own receipts never come through here, they go
          // straight into its own ledger.
          ownerOrgId: books,
          date: payload.occurredOn,
          spendingEntityId,
          label: payload.label,
          direction: TransactionDirection.INCOME,
          amount: payload.amount.toFixed(2),
          paymentMethod: (payload.paymentMethod as PaymentMethod | null) ?? PaymentMethod.VIREMENT,
          status: TransactionStatus.PENDING,
          sourceType: TREASURY_REQUEST_SOURCE,
          sourceId: payload.requestId,
          createdBy: payload.createdBy,
        })
        .returning();
      // An income declaration may be in cash: the club collected banknotes on a
      // stand and the BDE now holds them, so the caisse has to show them.
      await this.cashLeg.sync(this.db, row);
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [row] = await this.db
          .select()
          .from(transactions)
          .where(
            and(
              eq(transactions.ownerOrgId, books),
              eq(transactions.sourceType, TREASURY_REQUEST_SOURCE),
              eq(transactions.sourceId, payload.requestId),
            ),
          )
          .limit(1);
        return row ?? null;
      }
      throw err;
    }
  }

  private async resolveOrgLineEntity(orgId: string | null): Promise<string | null> {
    if (!orgId) return null;
    const [row] = await this.db
      .select({ id: spendingEntities.id })
      .from(spendingEntities)
      .where(
        and(
          eq(spendingEntities.parentOrgId, orgId),
          eq(spendingEntities.kind, "ORG_LINE"),
          isNull(spendingEntities.deletedAt),
        ),
      )
      .orderBy(asc(spendingEntities.createdAt))
      .limit(1);
    return row?.id ?? null;
  }

  /**
   * Refuse edits to the fields an auto-created row derives from its source.
   *
   * A cotisation batch recomputes its own `amount`, `date` and `paymentMethod`
   * from its member cotisations, so a treasurer edit would either be silently
   * overwritten on the next payment or, for the batch key, detach the line from
   * the cotisations behind it. The same applies to NDF and treasury-request
   * rows, which mirror an approved document.
   *
   * Everything else on an auto row stays editable: remarks, receipt reference,
   * verified, and the spending entity are all the treasurer's to set.
   *
   * A cotisation refund is the exception for date and method. It is posted on
   * the archive day with the batch's method, which is rarely how the money
   * really went back (2026-10-07: a Lydia line dated that day, for a virement
   * sent on 02/10), and it cannot be deleted, so the treasurer restates both to
   * match the statement. The amount stays the cotisation's. A transfer method
   * stays refused: it would flip the caisse leg's sense.
   */
  private assertDerivedFieldsUntouched(existing: Transaction, dto: UpdateTransactionDto): void {
    if (!existing.sourceType) return;
    const refund = existing.sourceType === COTISATION_REFUND_SOURCE;

    const locked: string[] = [];
    if (!refund && dto.date !== undefined && dto.date !== existing.date) locked.push("la date");
    if (dto.amount !== undefined && dto.amount.toFixed(2) !== existing.amount) {
      locked.push("le montant");
    }
    // Compared as strings: the DTO enums and Drizzle's pgEnum unions hold the
    // same values but are nominally different types.
    if (
      dto.paymentMethod !== undefined &&
      String(dto.paymentMethod) !== existing.paymentMethod &&
      (!refund || isLedgerTransfer(dto.paymentMethod))
    ) {
      locked.push("le moyen de paiement");
    }
    if (dto.direction !== undefined && String(dto.direction) !== existing.direction) {
      locked.push("le sens");
    }
    if (locked.length === 0) return;

    throw new BadRequestException(
      `Cette ligne est générée automatiquement : ${locked.join(", ")} ne peut pas être modifié ici. Modifiez la source (cotisation, note de frais ou demande) à la place.`,
    );
  }

  /**
   * Ensure the chosen spending entity exists and is not archived. Refusing
   * archived entities at write time prevents new rows from landing on an
   * entity that has been hidden from selectors (the "hide-from-selectors,
   * keep-in-reports" invariant only makes sense for historical rows).
   */
  /**
   * Can this line carry a transaction on these books? The rule is asymmetric,
   * and the asymmetry IS the model, so it is written as two cases rather than
   * one clever predicate:
   *
   *   own books: the line must belong to the org whose books these are
   *   BDE books: any org's line will do, as long as it is not org-private
   *
   * The second case is the point of the whole spending-entity axis: the BDE
   * spends on a club's line all the time, because it holds the club's money.
   */
  private async assertSpendingEntityUsable(
    spendingEntityId: string,
    books: TreasuryScope,
  ): Promise<void> {
    const umbrellaOrgId = await this.organizations.umbrellaOrgId();
    const ownBooks = books !== umbrellaOrgId;
    const [row] = await this.db
      .select({ id: spendingEntities.id })
      .from(spendingEntities)
      .where(
        and(
          eq(spendingEntities.id, spendingEntityId),
          isNull(spendingEntities.deletedAt),
          ...(ownBooks ? [eq(spendingEntities.parentOrgId, books)] : []),
        ),
      )
      .limit(1);
    if (!row) {
      throw new BadRequestException(`Spending entity ${spendingEntityId} not found or archived`);
    }
  }
}
