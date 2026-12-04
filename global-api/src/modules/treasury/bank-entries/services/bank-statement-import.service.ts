import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { and, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { bankEntries } from "../entities/bank-entry.schema";
import { reconciliations } from "../entities/bank-entry.schema";
import { BankAccountConfigService } from "./bank-account-config.service";
import { TransactionsService } from "@modules/treasury/transactions/services/transactions.service";
import {
  TransactionDirection,
  TransactionStatus,
} from "@modules/treasury/transactions/dto/transaction.dto";
import type { TreasuryScope } from "@modules/treasury/scope";
import {
  flagDuplicates,
  parseBankStatement,
  statementFingerprint,
  type ExistingEntry,
  type ParsedStatementLine,
} from "./bank-statement-parse";
import type { StatementPatch } from "../dto/bank-statement-import.dto";

/** A ledger line the import preview may point at. Named, never linked. */
interface LedgerCandidate {
  id: string;
  date: string;
  label: string;
  amount: string;
  direction: TransactionDirection;
}

/** How confident we are that this movement is already in Compta détaillée. */
export type ComptaMatch = "CERTAIN" | "PROBABLE" | "POSSIBLE" | "ABSENT";

export interface StatementPreviewRow extends ParsedStatementLine {
  /** Exact match on date + direction + amount + label against a live entry. */
  duplicate: boolean;
  /** Same day, same direction, same amount, but a different wording. */
  possibleDuplicate: boolean;
  comptaMatch: ComptaMatch;
  /** The ledger line behind a non-ABSENT verdict, so the chip can name it. */
  comptaLabel: string | null;
  comptaDate: string | null;
}

export interface StatementPreview {
  accountNumber: string;
  periodStart: string;
  periodEnd: string;
  openingBalance: string;
  closingBalance: string;
  computedClosing: string;
  /** The file's own arithmetic: opening + movements === closing. */
  fileConsistent: boolean;
  /** True once a `bank_account_config` row exists for these books. */
  hasConfig: boolean;
  /**
   * False when the comparison would be meaningless: no opening balance on
   * record, or a statement that starts before the books do. A stated
   * "comparaison impossible" beats a confidently wrong drift.
   */
  balanceComparable: boolean;
  /** App balance the day before the period, against the statement's opening. */
  appOpeningBalance: string | null;
  openingDrift: string | null;
  rows: StatementPreviewRow[];
  skipped: { sourceRow: number; reason: string }[];
  counts: { total: number; toImport: number; duplicates: number; skipped: number };
}

export interface StatementCommitResult {
  /** The batch uuid. Named `id` so the audit interceptor resolves it. */
  id: string;
  filename: string;
  periodStart: string;
  periodEnd: string;
  accountNumber: string;
  openingBalance: string;
  closingBalance: string;
  fileConsistent: boolean;
  imported: number;
  duplicates: number;
  excluded: number;
  skipped: number;
}

export interface StatementBatchSummary {
  batchId: string;
  from: string;
  to: string;
  count: number;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}

/** Whole days between two `YYYY-MM-DD` strings. */
function daysApart(a: string, b: string): number {
  const ms = Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`);
  return Math.abs(ms) / 86_400_000;
}

/** The day before `date`, as `YYYY-MM-DD`. */
function dayBefore(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

@Injectable()
export class BankStatementImportService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly config: BankAccountConfigService,
    private readonly transactions: TransactionsService,
  ) {}

  // ── Preview ────────────────────────────────────────────────────────

  async preview(file: Buffer, books: TreasuryScope): Promise<StatementPreview> {
    const parsed = parseBankStatement(file);
    const existing = await this.existingInPeriod(parsed.periodStart, parsed.periodEnd, books);
    const ledger = await this.transactions.listForBankMatching(
      books,
      this.widen(parsed.periodStart, -15),
      this.widen(parsed.periodEnd, 15),
    );

    const rows = this.decorate(parsed.lines, existing, ledger);

    const config = await this.config.get(books);
    const balanceComparable = Boolean(config) && parsed.periodStart >= config!.openingDate;
    const appOpeningBalance = balanceComparable
      ? await this.balanceBefore(parsed.periodStart, books, Number(config!.openingBalance))
      : null;

    const duplicates = rows.filter((r) => r.duplicate).length;
    return {
      accountNumber: parsed.accountNumber,
      periodStart: parsed.periodStart,
      periodEnd: parsed.periodEnd,
      openingBalance: parsed.openingBalance,
      closingBalance: parsed.closingBalance,
      computedClosing: parsed.computedClosing,
      fileConsistent: parsed.fileConsistent,
      hasConfig: Boolean(config),
      balanceComparable,
      appOpeningBalance,
      openingDrift:
        appOpeningBalance === null
          ? null
          : (Number(appOpeningBalance) - Number(parsed.openingBalance)).toFixed(2),
      rows,
      skipped: parsed.skipped,
      counts: {
        total: parsed.lines.length,
        toImport: rows.length - duplicates,
        duplicates,
        skipped: parsed.skipped.length,
      },
    };
  }

  // ── Commit ─────────────────────────────────────────────────────────

  async commit(
    file: Buffer,
    patches: StatementPatch[],
    filename: string,
    books: TreasuryScope,
    actorId: string,
  ): Promise<StatementCommitResult> {
    const parsed = parseBankStatement(file);
    const existing = await this.existingInPeriod(parsed.periodStart, parsed.periodEnd, books);
    const rows = this.decorate(parsed.lines, existing, []);
    const byRow = new Map(patches.map((p) => [p.sourceRow, p]));

    // A fingerprint already held by a LIVE row cannot be reused, or the partial
    // unique index refuses the insert. That happens legitimately: the bank can
    // list the very same movement twice in one day with identical wording, and
    // the second one is real money. Such a line commits with a NULL fingerprint,
    // which is the same escape hatch a forced duplicate uses.
    const takenFingerprints = new Set(
      existing.filter((e) => e.importFingerprint).map((e) => e.importFingerprint!),
    );

    const batchId = randomUUID();
    let imported = 0;
    let duplicates = 0;
    let excluded = 0;

    for (const row of rows) {
      const patch = byRow.get(row.sourceRow);
      if (patch?.exclude) {
        excluded++;
        continue;
      }
      if (row.duplicate && !patch?.force) {
        duplicates++;
        continue;
      }

      const merged = this.applyPatch(row, patch);
      const fingerprint =
        patch?.force || takenFingerprints.has(merged.fingerprint) ? null : merged.fingerprint;

      try {
        await this.db.insert(bankEntries).values({
          ownerOrgId: books,
          date: merged.date,
          cashedDate: null,
          label: merged.label,
          direction: merged.direction,
          amount: merged.amount,
          operationType: merged.operationType,
          // A line on a bank statement has already settled, by definition. The
          // table's PENDING default is for a hand-entered cheque.
          status: TransactionStatus.COMPLETED,
          importFingerprint: fingerprint,
          importBatchId: batchId,
          createdBy: actorId,
        });
        if (fingerprint) takenFingerprints.add(fingerprint);
        imported++;
      } catch (err) {
        // The index only fires on a concurrent import of the same statement.
        // Counting it as a duplicate is the honest outcome: the row is there.
        if (!isUniqueViolation(err)) throw err;
        duplicates++;
      }
    }

    return {
      id: batchId,
      filename,
      periodStart: parsed.periodStart,
      periodEnd: parsed.periodEnd,
      accountNumber: parsed.accountNumber,
      openingBalance: parsed.openingBalance,
      closingBalance: parsed.closingBalance,
      fileConsistent: parsed.fileConsistent,
      imported,
      duplicates,
      excluded,
      skipped: parsed.skipped.length,
    };
  }

  // ── Undo ───────────────────────────────────────────────────────────

  /**
   * Archive every entry of one batch.
   *
   * Refuses when any of them is reconciled, and that refusal is load-bearing
   * rather than cautious. Archiving is a SOFT delete, so the composite foreign
   * key's ON DELETE CASCADE never fires, and `listForTransaction` joins
   * `bank_entries` without filtering `deleted_at`. Undoing silently would leave
   * ledger lines reading "rapproché" against entries that no longer appear
   * anywhere, which is worse than making the treasurer un-reconcile first.
   */
  async undo(
    batchId: string,
    books: TreasuryScope,
    actorId: string,
  ): Promise<{ archived: number }> {
    const linked = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(bankEntries)
      .innerJoin(reconciliations, eq(reconciliations.bankEntryId, bankEntries.id))
      .where(
        and(
          eq(bankEntries.ownerOrgId, books),
          eq(bankEntries.importBatchId, batchId),
          isNull(bankEntries.deletedAt),
        ),
      );
    const reconciled = linked[0]?.count ?? 0;
    if (reconciled > 0) {
      throw new BadRequestException(
        `Cet import ne peut pas être annulé : ${reconciled} écriture(s) sont déjà rapprochées. Supprimez d'abord ces rapprochements.`,
      );
    }

    const archived = await this.db
      .update(bankEntries)
      .set({ deletedAt: new Date(), updatedAt: new Date(), updatedBy: actorId })
      .where(
        and(
          eq(bankEntries.ownerOrgId, books),
          eq(bankEntries.importBatchId, batchId),
          isNull(bankEntries.deletedAt),
        ),
      )
      .returning({ id: bankEntries.id });

    if (archived.length === 0) {
      throw new NotFoundException("Import introuvable ou déjà annulé.");
    }
    return { archived: archived.length };
  }

  /**
   * The last ten import batches still live on these books.
   *
   * Exists so "Annuler cet import" survives navigating away. Derived with a
   * GROUP BY rather than stored in a statements table, because the batch id on
   * the rows is already the only fact this needs.
   */
  async recentBatches(books: TreasuryScope): Promise<StatementBatchSummary[]> {
    const rows = await this.db
      .select({
        batchId: bankEntries.importBatchId,
        from: sql<string>`min(${bankEntries.date})`,
        to: sql<string>`max(${bankEntries.date})`,
        count: sql<number>`count(*)::int`,
      })
      .from(bankEntries)
      .where(
        and(
          eq(bankEntries.ownerOrgId, books),
          isNull(bankEntries.deletedAt),
          sql`${bankEntries.importBatchId} IS NOT NULL`,
        ),
      )
      .groupBy(bankEntries.importBatchId)
      .orderBy(sql`max(${bankEntries.createdAt}) DESC`)
      .limit(10);
    return rows.map((r) => ({
      batchId: r.batchId!,
      from: r.from,
      to: r.to,
      count: r.count,
    }));
  }

  // ── Internals ──────────────────────────────────────────────────────

  private widen(date: string, days: number): string {
    return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  }

  private applyPatch(row: StatementPreviewRow, patch: StatementPatch | undefined) {
    if (!patch) return row;
    const date = patch.date ?? row.date;
    const direction = patch.direction ?? row.direction;
    const amount = patch.amount !== undefined ? patch.amount.toFixed(2) : row.amount;
    const label = (patch.label ?? row.label).slice(0, 255);
    const operationType =
      patch.operationType !== undefined ? patch.operationType?.trim() || null : row.operationType;
    return {
      ...row,
      date,
      direction,
      amount,
      label,
      operationType,
      // Recomputed from the corrected values: a line the treasurer reworded is a
      // different line, and must not answer to the original's fingerprint.
      fingerprint: statementFingerprint(date, direction, amount, label),
    };
  }

  /** Live entries over the statement's period, the only ones a duplicate can be. */
  private async existingInPeriod(from: string, to: string, books: TreasuryScope) {
    return this.db
      .select({
        date: bankEntries.date,
        direction: bankEntries.direction,
        amount: bankEntries.amount,
        label: bankEntries.label,
        importFingerprint: bankEntries.importFingerprint,
      })
      .from(bankEntries)
      .where(
        and(
          eq(bankEntries.ownerOrgId, books),
          isNull(bankEntries.deletedAt),
          gte(bankEntries.date, from),
          lte(bankEntries.date, to),
        ),
      );
  }

  /**
   * The running balance immediately before the period, computed the same way
   * `BankEntriesService.list` computes its window: the configured opening
   * balance plus every live entry dated earlier.
   */
  private async balanceBefore(
    periodStart: string,
    books: TreasuryScope,
    openingBalance: number,
  ): Promise<string> {
    const [row] = await this.db
      .select({
        total: sql<string>`coalesce(sum(case when ${bankEntries.direction} = 'INCOME' then ${bankEntries.amount}::numeric else -${bankEntries.amount}::numeric end), 0)`,
      })
      .from(bankEntries)
      .where(
        and(
          eq(bankEntries.ownerOrgId, books),
          isNull(bankEntries.deletedAt),
          lte(bankEntries.date, dayBefore(periodStart)),
        ),
      );
    return (openingBalance + Number(row?.total ?? 0)).toFixed(2);
  }

  /** Duplicate flags (see `flagDuplicates`) plus the Compta détaillée verdict. */
  private decorate(
    lines: ParsedStatementLine[],
    existing: ExistingEntry[],
    ledger: LedgerCandidate[],
  ): StatementPreviewRow[] {
    const flags = flagDuplicates(lines, existing);
    return lines.map((line, i) => {
      const { match, candidate } = this.matchLedger(line, ledger);
      return {
        ...line,
        duplicate: flags[i].duplicate,
        possibleDuplicate: flags[i].possibleDuplicate,
        comptaMatch: match,
        comptaLabel: candidate?.label ?? null,
        comptaDate: candidate?.date ?? null,
      };
    });
  }

  /**
   * Fuzzy, informational, and never a blocker: the treasurer wants to see which
   * statement lines have no counterpart in Compta détaillée yet, because the
   * ledger is supposed to know about a movement before the bank confirms it.
   * A "peut-être" is a useful answer here, so the tiers do not collapse to a
   * yes or no.
   */
  private matchLedger(
    line: ParsedStatementLine,
    ledger: LedgerCandidate[],
  ): { match: ComptaMatch; candidate: { label: string; date: string } | null } {
    const sameSide = ledger.filter((t) => t.direction === line.direction);
    const target = Number(line.amount);
    const exact = sameSide.filter((t) => Math.abs(Number(t.amount) - target) < 0.005);

    const within = (pool: typeof sameSide, days: number) =>
      pool
        .filter((t) => daysApart(t.date, line.date) <= days)
        .sort((a, b) => daysApart(a.date, line.date) - daysApart(b.date, line.date))[0];

    const certain = within(exact, 3);
    if (certain) return { match: "CERTAIN", candidate: certain };
    const probable = within(exact, 15);
    if (probable) return { match: "PROBABLE", candidate: probable };

    const tolerance = Math.max(1, target * 0.01);
    const near = sameSide.filter((t) => Math.abs(Number(t.amount) - target) <= tolerance);
    const possible = within(near, 7);
    if (possible) return { match: "POSSIBLE", candidate: possible };

    return { match: "ABSENT", candidate: null };
  }
}
