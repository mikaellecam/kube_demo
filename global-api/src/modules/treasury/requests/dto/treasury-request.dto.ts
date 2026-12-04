import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from "class-validator";
import { PaymentMethod } from "@modules/treasury/transactions/dto/transaction.dto";

/**
 * `SpendRequest` is LEGACY: asking permission before spending never matched what
 * A&Cs actually do — someone pays out of pocket and claims it back through an
 * NDF. Nothing creates one any more; the value stays so historical rows still
 * read and filter.
 */
export enum TreasuryRequestKind {
  IncomeDeclaration = "INCOME_DECLARATION",
  SpendRequest = "SPEND_REQUEST",
}

export enum TreasuryRequestStatus {
  Submitted = "SUBMITTED",
  Approved = "APPROVED",
  Rejected = "REJECTED",
  Cancelled = "CANCELLED",
}

/** Always an income declaration — `kind` is not accepted, it is stamped. */
export class CreateTreasuryRequestDto {
  @ApiProperty({ description: "Short title shown in the queue and the ledger." })
  @IsString()
  @MaxLength(200)
  label!: string;

  @ApiPropertyOptional({ description: "Context for the treasurer (what, why, from whom)." })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({ description: "Positive amount in euros." })
  // Submitted as multipart/form-data (attachments), so every field arrives as a
  // string — without this coercion `@IsNumber` rejects every request.
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @ApiProperty({ description: "Date the money was received, YYYY-MM-DD." })
  @IsDateString()
  occurredOn!: string;

  @ApiPropertyOptional({ description: "Which of the org's spending entities this concerns." })
  @IsOptional()
  @IsUUID()
  spendingEntityId?: string;

  @ApiPropertyOptional({ enum: PaymentMethod, description: "How the money came in." })
  @IsOptional()
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod;
}

/**
 * Corrections the treasurer applies while validating.
 *
 * Every field is optional and merged only when present, so validating without
 * touching anything leaves the declaration exactly as the org filed it. The
 * corrected values are what reaches the ledger: the approval event is emitted
 * from the row AFTER this patch lands.
 *
 * `spendingEntityId: null` clears the entity, `undefined` leaves it alone
 * (`@IsOptional` skips validation for both).
 */
export class ApproveTreasuryRequestDto {
  @ApiPropertyOptional({ description: "Corrected title." })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  label?: string;

  @ApiPropertyOptional({ description: "Corrected details." })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({ description: "Corrected positive amount in euros." })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount?: number;

  @ApiPropertyOptional({ description: "Corrected date the money was received, YYYY-MM-DD." })
  @IsOptional()
  @IsDateString()
  occurredOn?: string;

  @ApiPropertyOptional({ description: "Corrected spending entity, must belong to the same org." })
  @IsOptional()
  @IsUUID()
  spendingEntityId?: string | null;

  @ApiPropertyOptional({ enum: PaymentMethod, description: "Corrected payment method." })
  @IsOptional()
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod | null;
}

export class RejectTreasuryRequestDto {
  @ApiProperty({ description: "Why — shown to the A&C, so it must be actionable." })
  @IsString()
  @MaxLength(1000)
  reason!: string;
}

export class TreasuryRequestQueryDto {
  @ApiPropertyOptional({ enum: TreasuryRequestKind })
  @IsOptional()
  @IsEnum(TreasuryRequestKind)
  kind?: TreasuryRequestKind;

  @ApiPropertyOptional({ enum: TreasuryRequestStatus })
  @IsOptional()
  @IsEnum(TreasuryRequestStatus)
  status?: TreasuryRequestStatus;

  @ApiPropertyOptional({ description: "Admin queue only — filter to one org." })
  @IsOptional()
  @IsUUID()
  orgId?: string;
}

export interface TreasuryRequestAttachmentRow {
  id: string;
  slot: number;
  filename: string;
  mimeType: string;
}

export interface TreasuryRequestRow {
  id: string;
  kind: TreasuryRequestKind;
  status: TreasuryRequestStatus;
  orgId: string;
  orgName: string | null;
  spendingEntityId: string | null;
  spendingEntityName: string | null;
  label: string;
  description: string | null;
  amount: string;
  occurredOn: string;
  paymentMethod: string | null;
  submittedBy: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  transactionId: string | null;
  createdAt: string;
  updatedAt: string;
  attachments: TreasuryRequestAttachmentRow[];
}
