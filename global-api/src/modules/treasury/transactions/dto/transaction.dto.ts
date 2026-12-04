import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  Min,
  ValidateIf,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { BooleanQuery } from "@common/dto/boolean-query";
import { PaginationQueryDto } from "@common/dto/pagination.dto";
// Type-only, so the runtime import cycle with bank-entry.dto (which reads this
// module's enums as values) never forms.
import type { ReconciliationStatus } from "@modules/treasury/bank-entries/dto/bank-entry.dto";

export enum TransactionDirection {
  INCOME = "INCOME",
  EXPENSE = "EXPENSE",
}

export enum PaymentMethod {
  CARTE = "CARTE",
  VIREMENT = "VIREMENT",
  LYDIA = "LYDIA",
  SUMUP = "SUMUP",
  ESPECES = "ESPECES",
  /** A treasurer squaring a discrepancy, not money moving through a channel. */
  REEQUILIBRAGE = "REEQUILIBRAGE",
  /**
   * Cash walked to the bank, or drawn from it. Stated from the bank's point of
   * view: INCOME is a deposit, EXPENSE is a retrait. See `isLedgerTransfer`.
   */
  DEPOT_ESPECES = "DEPOT_ESPECES",
}

/**
 * Is this line money changing CONTAINER rather than entering or leaving the
 * books?
 *
 * The one thing the "every line lands on exactly one side, decided by the
 * payment method" rule cannot express. A transfer lands on both, with opposite
 * signs, which has three consequences that every caller of this predicate is
 * enforcing one of:
 *
 * - it carries no spending entity, because it is not spending;
 * - it is excluded from every recette/dépense total (Bilan, summary cards,
 *   monthly series) and contributes 0 to the total running balance, because the
 *   money was already in the books before it moved;
 * - its caisse leg runs OPPOSITE to its direction, unlike an ESPECES line whose
 *   leg follows it.
 *
 * The SQL sides of this live in `LedgerControlService`, `BilanService` and the
 * ledger window functions, which cannot call a TypeScript predicate. Grep for
 * DEPOT_ESPECES when changing any of them.
 */
export function isLedgerTransfer(paymentMethod: string): boolean {
  // Takes a plain string because Drizzle types the column as its own literal
  // union rather than as this enum, and both kinds of caller exist. `String()`
  // puts the two sides on the same type without losing the reference to the
  // enum member, so the value here cannot drift from the one in the schema.
  return paymentMethod === String(PaymentMethod.DEPOT_ESPECES);
}

export enum TransactionStatus {
  PENDING = "PENDING",
  COMPLETED = "COMPLETED",
}

export class CreateTransactionDto {
  @ApiProperty({ example: "2026-05-15" })
  @IsDateString()
  date!: string;

  @ApiPropertyOptional({
    description: "When the money actually moved (Encaissé in the Excel)",
    example: "2026-05-17",
  })
  @IsOptional()
  @IsDateString()
  cashedDate?: string;

  @ApiProperty({
    description:
      "Spending entity this transaction is attributed to. Required: a transaction without an entity disappears from every entity-scoped report (Bilan, Mandate, Relevé). Omitted for DEPOT_ESPECES, which is not spending.",
  })
  // A transfer is deliberately absent from those reports, so the one reason the
  // field is mandatory does not apply to it. `ValidateIf` skips every validator
  // below when it returns false, which is what makes the field optional rather
  // than merely nullable.
  @ValidateIf((o: CreateTransactionDto) => !isLedgerTransfer(o.paymentMethod))
  @IsUUID()
  spendingEntityId?: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  label!: string;

  @ApiProperty({ enum: TransactionDirection })
  @IsEnum(TransactionDirection)
  direction!: TransactionDirection;

  @ApiProperty({ example: 49.99 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @ApiProperty({ enum: PaymentMethod })
  @IsEnum(PaymentMethod)
  paymentMethod!: PaymentMethod;

  @ApiPropertyOptional({ enum: TransactionStatus, default: TransactionStatus.COMPLETED })
  @IsOptional()
  @IsEnum(TransactionStatus)
  status?: TransactionStatus;

  @ApiPropertyOptional({ description: "Pièce comptable: invoice/receipt reference" })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  receiptReference?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  verified?: boolean;

  @ApiPropertyOptional({ description: "Free-text notes (Remarques)" })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  remarks?: string;
}

export class UpdateTransactionDto extends PartialType(CreateTransactionDto) {}

export class ToggleVerifiedDto {
  @ApiProperty()
  @IsBoolean()
  verified!: boolean;
}

export class TransactionQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: "Filter on date >= from", example: "2026-01-01" })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: "Filter on date <= to", example: "2026-12-31" })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({
    description:
      "Restrict to the mandate whose window contains today. The window depends on whose books: 15 Feb to 14 Feb on the BDE's, 1 Sept to 31 Aug on an association's own. The resolved year comes back on the summary response.",
  })
  @IsOptional()
  @BooleanQuery()
  @IsBoolean()
  currentMandate?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  spendingEntityId?: string;

  @ApiPropertyOptional({ enum: TransactionDirection })
  @IsOptional()
  @IsEnum(TransactionDirection)
  direction?: TransactionDirection;

  @ApiPropertyOptional({ enum: PaymentMethod })
  @IsOptional()
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod;

  @ApiPropertyOptional()
  @IsOptional()
  @BooleanQuery()
  @IsBoolean()
  verified?: boolean;

  @ApiPropertyOptional({
    description:
      "Is this line already explained by a bank entry? `false` means it still owes work and includes a partially linked line, matching what `?reconciled=false` means on bank entries. Drives the reconciliation drawer's candidate list.",
  })
  @IsOptional()
  @BooleanQuery()
  @IsBoolean()
  reconciled?: boolean;

  @ApiPropertyOptional({ enum: TransactionStatus })
  @IsOptional()
  @IsEnum(TransactionStatus)
  status?: TransactionStatus;

  @ApiPropertyOptional({ description: "Substring match on label" })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: "Filter on source_type (e.g. EXPENSE_REPORT to find auto-created)",
  })
  @IsOptional()
  @IsString()
  sourceType?: string;
}

export interface TransactionSummary {
  totalIncome: string;
  totalExpense: string;
  balance: string;
  count: number;
  /** The mandate these totals cover, when `currentMandate` was asked for. */
  mandateYear: string | null;
}

/**
 * Row returned by the list endpoint. Includes the running cumulative balance
 * computed over the entire non-deleted ledger ordered by (date asc, created
 * asc) — matches the Excel "Solde" column semantics.
 */
export interface TransactionListRow {
  id: string;
  date: string;
  cashedDate: string | null;
  spendingEntityId: string | null;
  /** Joined from spending_entities, archived ones included. */
  spendingEntityName: string | null;
  label: string;
  direction: TransactionDirection;
  amount: string;
  paymentMethod: PaymentMethod;
  status: TransactionStatus;
  receiptReference: string | null;
  verified: boolean;
  remarks: string | null;
  sourceType: string | null;
  sourceId: string | null;
  createdAt: string;
  updatedAt: string;
  /** Cumulative balance through and including this row. */
  /** The same cumulation with ESPECES rows contributing 0, to match the bank. */
  /** Display name of the author, null for a system write or a pre-audit row. */
  createdByName: string | null;
  updatedByName: string | null;
  runningBalance: string;
  bankBalance: string;
  /**
   * Do the linked bank movements add up to this line? Same three states, and
   * the same tolerance, the bank side shows: every ledger row is meant to end
   * up COMPLETE, so NONE is a to-do rather than a neutral default.
   */
  reconciliationStatus: ReconciliationStatus;
  /** The bank movements that explain this line. Empty when NONE. */
  bankEntries: {
    /** The link row, so the ledger side can unlink without looking it up. */
    reconciliationId: string;
    id: string;
    date: string;
    label: string;
    amount: string;
    direction: TransactionDirection;
    /** Partial-match amount carried by the link, null when it settles in full. */
    linkAmount: string | null;
  }[];
}

/**
 * Treasury-owned slice of the app settings. Kept out of the public
 * `AppSettingsDto`, which the mobile app reads: cotisation pricing and the
 * caisse destination are internal BDE config.
 */
export class UpdateCotisationSettingsDto {
  @ApiPropertyOptional({ example: "20.00" })
  @IsOptional()
  @IsString()
  priceFull?: string;

  @ApiPropertyOptional({ example: "10.00" })
  @IsOptional()
  @IsString()
  priceDemi?: string;
}
