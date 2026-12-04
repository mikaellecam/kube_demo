import {
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { TransactionDirection } from "@modules/treasury/transactions/dto/transaction.dto";

const MANDATE_RE = /^\d{4}-\d{4}$/;

export class CreateOrgBudgetLineDto {
  @ApiProperty({ example: "Location de la salle" })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  label!: string;

  @ApiProperty({ enum: TransactionDirection, example: TransactionDirection.EXPENSE })
  @IsEnum(TransactionDirection)
  direction!: TransactionDirection;

  @ApiProperty({ example: 900, description: "Always positive; `direction` carries the sign" })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  plannedAmount!: number;

  @ApiProperty({ example: "2026-2027" })
  @IsString()
  @Matches(MANDATE_RE, { message: "L'année doit être au format AAAA-AAAA" })
  mandateYear!: string;

  @ApiPropertyOptional({
    description: "The event or activity this plans for. Omit for a year-level line.",
  })
  @IsOptional()
  @IsUUID()
  spendingEntityId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  comments?: string;
}

export class UpdateOrgBudgetLineDto extends PartialType(CreateOrgBudgetLineDto) {}

export class OrgBudgetQueryDto {
  @ApiPropertyOptional({ example: "2026-2027" })
  @IsOptional()
  @IsString()
  @Matches(MANDATE_RE, { message: "L'année doit être au format AAAA-AAAA" })
  mandateYear?: string;
}

/** One planned line with what actually happened against it. */
export interface OrgBudgetLineWithActual {
  id: string;
  label: string;
  direction: "INCOME" | "EXPENSE";
  plannedAmount: string;
  spendingEntityId: string | null;
  spendingEntityName: string | null;
  comments: string | null;
  /**
   * Realised on the same entity and in the same direction over the year's
   * window. Null for a year-level line: with no entity to group on there is
   * nothing to attribute to it, and inventing a number would be worse than
   * admitting there isn't one.
   */
  actualAmount: string | null;
  /** planned - actual, from the org's point of view. Null when actual is. */
  difference: string | null;
}

export interface OrgBudgetSummary {
  mandateYear: string;
  /** The window the actuals were summed over, so the UI can name the period. */
  from: string;
  to: string;
  lines: OrgBudgetLineWithActual[];
  totals: {
    plannedIncome: string;
    plannedExpense: string;
    plannedNet: string;
    actualIncome: string;
    actualExpense: string;
    actualNet: string;
  };
}
