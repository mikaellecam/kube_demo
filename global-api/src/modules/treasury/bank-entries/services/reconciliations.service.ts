import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, desc, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { bankEntries, reconciliations, type Reconciliation } from "../entities/bank-entry.schema";
import { transactions } from "@modules/treasury/transactions/entities/transaction.schema";
import { CreateReconciliationDto } from "../dto/bank-entry.dto";
import type { TreasuryScope } from "@modules/treasury/scope";

export interface ReconciliationWithRefs extends Reconciliation {
  bankEntry: {
    id: string;
    date: string;
    label: string;
    amount: string;
    direction: string;
  };
  transaction: {
    id: string;
    date: string;
    label: string;
    amount: string;
    direction: string;
  };
}

@Injectable()
export class ReconciliationsService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /**
   * Link a bank line to a ledger row.
   *
   * Both endpoints are looked up under the SAME books, which is what makes a
   * cross-owner reconciliation impossible: matching an association's bank line
   * against a BDE transaction would put one real movement in two sets of
   * accounts. A row belonging to other books reports "not found" rather than
   * "forbidden", so the endpoint cannot be used to probe for ids.
   */
  async create(dto: CreateReconciliationDto, books: TreasuryScope): Promise<Reconciliation> {
    // Verify both endpoints exist, aren't soft-deleted, and are on these books.
    const [entry] = await this.db
      .select({ id: bankEntries.id })
      .from(bankEntries)
      .where(
        and(
          eq(bankEntries.id, dto.bankEntryId),
          eq(bankEntries.ownerOrgId, books),
          isNull(bankEntries.deletedAt),
        ),
      )
      .limit(1);
    if (!entry) throw new BadRequestException(`Bank entry ${dto.bankEntryId} not found`);

    const [tx] = await this.db
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(
          eq(transactions.id, dto.transactionId),
          eq(transactions.ownerOrgId, books),
          isNull(transactions.deletedAt),
        ),
      )
      .limit(1);
    if (!tx) throw new BadRequestException(`Transaction ${dto.transactionId} not found`);

    try {
      const [row] = await this.db
        .insert(reconciliations)
        .values({
          // Both endpoints were resolved under `books` above, so this is their
          // shared owner. The composite foreign keys re-check it against each
          // parent row, which is what makes a mismatch a 23503 instead of a
          // review comment.
          ownerOrgId: books,
          bankEntryId: dto.bankEntryId,
          transactionId: dto.transactionId,
          amount: dto.amount !== undefined ? dto.amount.toFixed(2) : null,
        })
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException("Ces deux écritures sont déjà rapprochées");
      }
      throw err;
    }
  }

  async listForBankEntry(
    bankEntryId: string,
    books: TreasuryScope,
  ): Promise<ReconciliationWithRefs[]> {
    const rows = await this.db
      .select({
        recon: reconciliations,
        tx: transactions,
      })
      .from(reconciliations)
      .innerJoin(transactions, eq(reconciliations.transactionId, transactions.id))
      .where(
        and(eq(reconciliations.bankEntryId, bankEntryId), eq(reconciliations.ownerOrgId, books)),
      )
      .orderBy(desc(transactions.date));

    if (rows.length === 0) return [];

    const [be] = await this.db
      .select()
      .from(bankEntries)
      .where(and(eq(bankEntries.id, bankEntryId), eq(bankEntries.ownerOrgId, books)))
      .limit(1);

    return rows.map(({ recon, tx }) => ({
      ...recon,
      bankEntry: be
        ? {
            id: be.id,
            date: be.date,
            label: be.label,
            amount: be.amount,
            direction: be.direction,
          }
        : { id: bankEntryId, date: "", label: "", amount: "0", direction: "" },
      transaction: {
        id: tx.id,
        date: tx.date,
        label: tx.label,
        amount: tx.amount,
        direction: tx.direction,
      },
    }));
  }

  async listForTransaction(
    transactionId: string,
    books: TreasuryScope,
  ): Promise<ReconciliationWithRefs[]> {
    const rows = await this.db
      .select({
        recon: reconciliations,
        be: bankEntries,
      })
      .from(reconciliations)
      .innerJoin(bankEntries, eq(reconciliations.bankEntryId, bankEntries.id))
      .where(
        and(
          eq(reconciliations.transactionId, transactionId),
          eq(reconciliations.ownerOrgId, books),
        ),
      )
      .orderBy(desc(bankEntries.date));

    const [tx] = await this.db
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, transactionId), eq(transactions.ownerOrgId, books)))
      .limit(1);

    return rows.map(({ recon, be }) => ({
      ...recon,
      bankEntry: {
        id: be.id,
        date: be.date,
        label: be.label,
        amount: be.amount,
        direction: be.direction,
      },
      transaction: tx
        ? {
            id: tx.id,
            date: tx.date,
            label: tx.label,
            amount: tx.amount,
            direction: tx.direction,
          }
        : { id: transactionId, date: "", label: "", amount: "0", direction: "" },
    }));
  }

  /**
   * Un-reconcile. Scoped, because this used to take a bare id and delete
   * whatever it named: any caller who learned a reconciliation id could unlink
   * somebody else's. The DELETE repeats the predicate rather than trusting the
   * SELECT, so there is no window between the two.
   */
  async delete(id: string, books: TreasuryScope): Promise<void> {
    const [row] = await this.db
      .select({ id: reconciliations.id })
      .from(reconciliations)
      .where(and(eq(reconciliations.id, id), eq(reconciliations.ownerOrgId, books)))
      .limit(1);
    if (!row) throw new NotFoundException(`Reconciliation ${id} not found`);
    await this.db
      .delete(reconciliations)
      .where(and(eq(reconciliations.id, id), eq(reconciliations.ownerOrgId, books)));
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}
