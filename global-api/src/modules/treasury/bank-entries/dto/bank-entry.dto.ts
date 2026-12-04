import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { BooleanQuery } from "@common/dto/boolean-query";
import { PaginationQueryDto } from "@common/dto/pagination.dto";
import {
  TransactionDirection,
  TransactionStatus,
} from "@modules/treasury/transactions/dto/transaction.dto";

/**
 * How much of a bank line the ledger accounts for.
 *
 * Three states rather than a boolean: one statement line can be settled by
 * several ledger rows of OPPOSITE directions (500 collected on Lydia lands as
 * 495 because 5 of frais came off the top), so "something is linked" and "the
 * movement is explained" are different questions. The old boolean answered the
 * first one and was read as the second, which turned a 490 discrepancy into a
 * green tick.
 */
export enum ReconciliationStatus {
  NONE = "NONE",
  PARTIAL = "PARTIAL",
  COMPLETE = "COMPLETE",
}

export class CreateBankEntryDto {
  @ApiProperty({ example: "2026-05-15" })
  @IsDateString()
  date!: string;

  @ApiPropertyOptional({ example: "2026-05-17" })
  @IsOptional()
  @IsDateString()
  cashedDate?: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  label!: string;

  @ApiProperty({ enum: TransactionDirection })
  @IsEnum(TransactionDirection)
  direction!: TransactionDirection;

  @ApiProperty({ example: 200.0 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  /**
   * The bank's own word for the movement ("Virement", "Prélèvement"), free text.
   * Replaced `paymentMethod` in migration 0097: that enum means how a STUDENT
   * paid the BDE and is shared with `transactions`, which is a different
   * vocabulary from what a bank does to an account.
   */
  @ApiPropertyOptional({ example: "Virement" })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  operationType?: string;

  @ApiPropertyOptional({ enum: TransactionStatus, default: TransactionStatus.COMPLETED })
  @IsOptional()
  @IsEnum(TransactionStatus)
  status?: TransactionStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  remarks?: string;
}

export class UpdateBankEntryDto extends PartialType(CreateBankEntryDto) {}

export class BankEntryQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ enum: TransactionDirection })
  @IsOptional()
  @IsEnum(TransactionDirection)
  direction?: TransactionDirection;

  @ApiPropertyOptional({ description: "Bank operation type, matched loosely" })
  @IsOptional()
  @IsString()
  operationType?: string;

  @ApiPropertyOptional({ enum: TransactionStatus })
  @IsOptional()
  @IsEnum(TransactionStatus)
  status?: TransactionStatus;

  @ApiPropertyOptional({
    description:
      "Filter to fully reconciled entries (true) or to everything still owing work (false, which includes partially linked ones)",
  })
  @IsOptional()
  @BooleanQuery()
  reconciled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string;
}

export interface BankEntryListRow {
  id: string;
  date: string;
  cashedDate: string | null;
  label: string;
  direction: TransactionDirection;
  amount: string;
  operationType: string | null;
  status: TransactionStatus;
  remarks: string | null;
  createdAt: string;
  updatedAt: string;
  /** Cumulative balance through and including this row, starting at the opening balance. */
  /** Display name of the author, null for a system write or a pre-audit row. */
  createdByName: string | null;
  updatedByName: string | null;
  runningBalance: string;
  /** Whether the linked ledger rows account for the whole movement. */
  reconciliationStatus: ReconciliationStatus;
}

export class UpsertBankConfigDto {
  @ApiProperty({ example: 11010.59 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  openingBalance!: number;

  @ApiProperty({ example: "2026-02-12" })
  @IsDateString()
  openingDate!: string;

  @ApiProperty({ example: "Compte LCL BDE" })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  accountLabel!: string;
}

export class ArchiveBankEntriesDto {
  @ApiProperty({ type: [String], description: "Bank entry ids to archive" })
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID("4", { each: true })
  ids!: string[];
}

export class CreateReconciliationDto {
  @ApiProperty()
  @IsUUID()
  bankEntryId!: string;

  @ApiProperty()
  @IsUUID()
  transactionId!: string;

  @ApiPropertyOptional({
    description: "Partial-match amount when the bank entry is split across multiple transactions",
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  amount?: number;
}
