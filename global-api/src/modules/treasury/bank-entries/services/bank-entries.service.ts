import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, eq, gte, ilike, inArray, isNull, lte, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import {
  bankEntries,
  RECONCILIATION_TOLERANCE,
  type BankEntry,
} from "../entities/bank-entry.schema";
import { BankAccountConfigService } from "./bank-account-config.service";
import { AuditService } from "@common/audit/audit.service";
import type { TreasuryScope } from "@modules/treasury/scope";
import {
  BankEntryListRow,
  BankEntryQueryDto,
  CreateBankEntryDto,
  ReconciliationStatus,
  UpdateBankEntryDto,
} from "../dto/bank-entry.dto";
import {
  TransactionDirection,
  TransactionStatus,
} from "@modules/treasury/transactions/dto/transaction.dto";
import type { PaginatedResult } from "@common/dto/pagination.dto";

@Injectable()
export class BankEntriesService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly bankConfig: BankAccountConfigService,
    private readonly audit: AuditService,
  ) {}

  /**
   * List bank entries with filters + running balance. The running balance
   * starts at `bank_account_config.openingBalance` and accumulates across the
   * non-deleted, ordered (date asc, created_at asc) ledger before being
   * filtered/sorted/paginated.
   */
  async list(
    query: BankEntryQueryDto,
    books: TreasuryScope,
  ): Promise<PaginatedResult<BankEntryListRow>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const offset = (page - 1) * limit;

    const conditions: SQL[] = [eq(bankEntries.ownerOrgId, books), isNull(bankEntries.deletedAt)];
    if (query.from) conditions.push(gte(bankEntries.date, query.from));
    if (query.to) conditions.push(lte(bankEntries.date, query.to));
    if (query.direction) conditions.push(eq(bankEntries.direction, query.direction));
    if (query.operationType) {
      conditions.push(ilike(bankEntries.operationType, `%${query.operationType}%`));
    }
    if (query.status) conditions.push(eq(bankEntries.status, query.status));
    if (query.search) conditions.push(ilike(bankEntries.label, `%${query.search}%`));

    /*
      What the ledger says this bank line is, and whether that covers it.

      Summed SIGNED: amounts are stored positive with the sign carried by
      `direction`, and one statement line is routinely settled by rows of
      opposite directions (a 500 Lydia recette and 5 of frais against a 495
      credit). Added as magnitudes those come to 505 and nothing ever balances.
      A partial link carries its own `amount`, which is the figure that settles,
      so it wins over the transaction's full amount when set.

      Soft-deleted transactions are excluded: archiving a ledger row leaves its
      reconciliation row behind, and a line nobody can see must not go on
      explaining a bank movement.
    */
    const linkedRows = sql`
      FROM "reconciliations" r
      JOIN "transactions" t ON t."id" = r."transaction_id" AND t."deleted_at" IS NULL
      WHERE r."bank_entry_id" = ${bankEntries.id}`;
    const linkedCount = sql`(SELECT count(*)::int ${linkedRows})`;
    const linkedTotal = sql`(SELECT COALESCE(SUM(
        CASE WHEN t."direction" = 'INCOME'
             THEN COALESCE(r."amount", t."amount")::numeric
             ELSE -COALESCE(r."amount", t."amount")::numeric
        END), 0) ${linkedRows})`;
    const movement = sql`(CASE WHEN ${bankEntries.direction} = 'INCOME'
             THEN ${bankEntries.amount}::numeric
             ELSE -${bankEntries.amount}::numeric
        END)`;
    // Tolerance, not equality: both sides are two-decimal numbers reached by
    // addition. Same threshold the reconciliation drawer uses.
    const settled = sql`${linkedCount} > 0 AND ABS(${linkedTotal} - ${movement}) < ${RECONCILIATION_TOLERANCE}`;

    // Part of the shared predicate rather than appended to the data query
    // alone. The count below reads this same `where`, and applying the filter
    // to only one of the two made `total` overcount: the client then believes
    // the page is truncated and downgrades its column filters to free text,
    // exactly while the treasurer is reconciling.
    //
    // `false` means "still owes work", so a partially linked entry stays in the
    // à-rapprocher list instead of disappearing on its first link.
    if (query.reconciled !== undefined) {
      conditions.push(query.reconciled ? sql`(${settled})` : sql`NOT (${settled})`);
    }
    const where = and(...conditions)!;

    const config = await this.bankConfig.get(books);
    // Falls to 0 when these books have no opening balance yet, which only ever
    // happens for an organization that has not set one. The page says so
    // explicitly rather than presenting a balance computed from an assumed
    // zero: `GET config` returns null and it prompts for it.
    const openingBalance = config ? Number(config.openingBalance) : 0;

    // Single query: window function over the filtered set, plus a LEFT JOIN
    // EXISTS for the reconciled boolean. PostgreSQL applies WHERE before the
    // window function, so the running balance reflects the filter; for the
    // unfiltered default view that matches the global ledger position the
    // treasurer expects from the Excel "Solde" column.
    //
    // ROWS, not the default RANGE. A RANGE frame ends at CURRENT ROW *plus all
    // its peers*, and `created_at` defaults to now(), which in Postgres is the
    // TRANSACTION start time: every line of one statement import shares it, so
    // all the same-dated ones became peers and every one of them displayed the
    // group total instead of a ledger. Harmless while each entry was typed by
    // hand in its own transaction, wrong the moment a batch arrives. `id` is
    // the final tiebreaker so the order is total and pagination cannot repeat
    // or skip a row.
    const result = await this.db.execute<{
      id: string;
      date: string;
      cashed_date: string | null;
      label: string;
      direction: TransactionDirection;
      amount: string;
      operation_type: string | null;
      status: TransactionStatus;
      remarks: string | null;
      created_at: Date;
      updated_at: Date;
      running_balance: string;
      reconciliation_status: ReconciliationStatus;
      created_by_name: string | null;
      updated_by_name: string | null;
    }>(sql`
      SELECT
        ${bankEntries}.*,
        ${openingBalance}::numeric +
          SUM(
            CASE WHEN ${bankEntries.direction} = 'INCOME'
                 THEN ${bankEntries.amount}::numeric
                 ELSE -${bankEntries.amount}::numeric
            END
          ) OVER (
            ORDER BY ${bankEntries.date} ASC, ${bankEntries.createdAt} ASC, ${bankEntries.id} ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
          )
          AS running_balance,
        CASE
          WHEN ${linkedCount} = 0 THEN 'NONE'
          WHEN ${settled} THEN 'COMPLETE'
          ELSE 'PARTIAL'
        END AS reconciliation_status,
        "creator"."name" AS created_by_name,
        "editor"."name" AS updated_by_name
      FROM ${bankEntries}
      LEFT JOIN "user" AS "creator" ON "creator"."id" = ${bankEntries.createdBy}
      LEFT JOIN "user" AS "editor" ON "editor"."id" = ${bankEntries.updatedBy}
      WHERE ${where}
      ORDER BY ${bankEntries.date} DESC, ${bankEntries.createdAt} DESC, ${bankEntries.id} DESC
      LIMIT ${limit} OFFSET ${offset}
    `);

    const totalRows = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(bankEntries)
      .where(where);
    const total = totalRows[0]?.count ?? 0;

    const data: BankEntryListRow[] = result.rows.map((r) => ({
      id: r.id,
      date: r.date,
      cashedDate: r.cashed_date,
      label: r.label,
      direction: r.direction,
      amount: r.amount,
      operationType: r.operation_type,
      status: r.status,
      remarks: r.remarks,
      // db.execute() raw rows may return timestamps as Date or string
      // depending on runtime. Normalize via Date constructor.
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
      runningBalance: r.running_balance,
      createdByName: r.created_by_name,
      updatedByName: r.updated_by_name,
      reconciliationStatus: r.reconciliation_status,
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
   * Where the account stands now, plus the opening balance it started from.
   *
   * Separate from `list`, whose `runningBalance` is computed over the FILTERED
   * set and therefore stops being the account's position the moment the
   * treasurer narrows the view. The headline figure on the page has to be the
   * real balance whatever the filters say.
   *
   * `currentBalance` falls back to the signed sum alone when no opening balance
   * is configured, which is the same assumption `list` already makes.
   */
  async summary(books: TreasuryScope): Promise<{
    openingBalance: string | null;
    openingDate: string | null;
    accountLabel: string | null;
    currentBalance: string;
    entryCount: number;
    lastEntryDate: string | null;
  }> {
    const config = await this.bankConfig.get(books);
    const [totals] = await this.db
      .select({
        movements: sql<string>`coalesce(sum(case when ${bankEntries.direction} = 'INCOME' then ${bankEntries.amount}::numeric else -${bankEntries.amount}::numeric end), 0)`,
        count: sql<number>`count(*)::int`,
        lastDate: sql<string | null>`max(${bankEntries.date})`,
      })
      .from(bankEntries)
      .where(and(eq(bankEntries.ownerOrgId, books), isNull(bankEntries.deletedAt)));

    const opening = config ? Number(config.openingBalance) : 0;
    return {
      openingBalance: config ? config.openingBalance : null,
      openingDate: config ? config.openingDate : null,
      accountLabel: config ? config.accountLabel : null,
      currentBalance: (opening + Number(totals?.movements ?? 0)).toFixed(2),
      entryCount: totals?.count ?? 0,
      lastEntryDate: totals?.lastDate ?? null,
    };
  }

  async findById(id: string, books: TreasuryScope): Promise<BankEntry> {
    const [row] = await this.db
      .select()
      .from(bankEntries)
      .where(
        and(
          eq(bankEntries.id, id),
          eq(bankEntries.ownerOrgId, books),
          isNull(bankEntries.deletedAt),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException(`Bank entry ${id} not found`);
    return row;
  }

  async create(dto: CreateBankEntryDto, books: TreasuryScope, actorId: string): Promise<BankEntry> {
    if (dto.cashedDate && dto.cashedDate < dto.date) {
      throw new BadRequestException("La date d'encaissement ne peut pas précéder la date");
    }
    const [row] = await this.db
      .insert(bankEntries)
      .values({
        ownerOrgId: books,
        date: dto.date,
        cashedDate: dto.cashedDate ?? null,
        label: dto.label,
        direction: dto.direction,
        amount: dto.amount.toFixed(2),
        operationType: dto.operationType?.trim() || null,
        // Hidden from the sheet (GENERAL-114), and what the CSV import writes.
        status: dto.status ?? TransactionStatus.COMPLETED,
        remarks: dto.remarks ?? null,
        createdBy: actorId,
      })
      .returning();
    return row;
  }

  async update(
    id: string,
    dto: UpdateBankEntryDto,
    books: TreasuryScope,
    actorId: string,
  ): Promise<BankEntry> {
    await this.findById(id, books);
    const [row] = await this.db
      .update(bankEntries)
      .set({
        ...(dto.date !== undefined && { date: dto.date }),
        ...(dto.cashedDate !== undefined && { cashedDate: dto.cashedDate || null }),
        ...(dto.label !== undefined && { label: dto.label }),
        ...(dto.direction !== undefined && { direction: dto.direction }),
        ...(dto.amount !== undefined && { amount: dto.amount.toFixed(2) }),
        ...(dto.operationType !== undefined && {
          operationType: dto.operationType?.trim() || null,
        }),
        ...(dto.status !== undefined && { status: dto.status }),
        ...(dto.remarks !== undefined && { remarks: dto.remarks || null }),
        updatedAt: new Date(),
        updatedBy: actorId,
      })
      .where(
        and(
          eq(bankEntries.id, id),
          eq(bankEntries.ownerOrgId, books),
          isNull(bankEntries.deletedAt),
        ),
      )
      .returning();
    return row;
  }

  /**
   * Archive a selection in ONE request.
   *
   * Not a client-side loop over `archive`: the per-user throttle is 50 requests
   * per 10 seconds, so ticking sixty rows and firing sixty DELETEs would 429
   * partway through and leave the selection half archived, with no way for the
   * treasurer to tell which half.
   *
   * Audited row by row from here rather than by an `@Audit` decorator on the
   * controller. A multi-row write has no single entity id for the interceptor to
   * resolve, and `singleton: true` would write the entityType STRING into
   * `audit_logs.entity_id`, which is `uuid NOT NULL`: the insert raises 22P02
   * and `AuditService.record` swallows it, so the trail would look present and
   * be empty.
   */
  async archiveMany(
    ids: string[],
    books: TreasuryScope,
    actorId: string,
  ): Promise<{ archived: number }> {
    if (ids.length === 0) return { archived: 0 };

    const rows = await this.db
      .update(bankEntries)
      .set({ deletedAt: new Date(), updatedAt: new Date(), updatedBy: actorId })
      .where(
        and(
          eq(bankEntries.ownerOrgId, books),
          inArray(bankEntries.id, ids),
          isNull(bankEntries.deletedAt),
        ),
      )
      .returning({ id: bankEntries.id, label: bankEntries.label, amount: bankEntries.amount });

    for (const row of rows) {
      await this.audit.record({
        userId: actorId,
        entityType: "bank_entry",
        entityId: row.id,
        action: "DELETE",
        changes: { label: row.label, amount: row.amount, bulk: true },
      });
    }
    return { archived: rows.length };
  }

  async archive(id: string, books: TreasuryScope, actorId: string): Promise<BankEntry> {
    await this.findById(id, books);
    const [row] = await this.db
      .update(bankEntries)
      .set({
        deletedAt: new Date(),
        updatedAt: new Date(),
        updatedBy: actorId,
      })
      .where(and(eq(bankEntries.id, id), eq(bankEntries.ownerOrgId, books)))
      .returning();
    return row;
  }
}
