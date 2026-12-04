import {
  IsDateString,
  IsEnum,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { PaginationQueryDto } from "@common/dto/pagination.dto";

/**
 * The movement types the API accepts.
 *
 * Deliberately narrower than `cashMovementTypeEnum`, which still carries the
 * legacy `TRANSFER` because the Postgres type does. There is one caisse per set
 * of books since 0108, so there is nothing to transfer to.
 */
export enum CashMovementType {
  INITIAL = "INITIAL",
  DEPOSIT = "DEPOSIT",
  WITHDRAWAL = "WITHDRAWAL",
  COTISATION = "COTISATION",
  PERMANENCE = "PERMANENCE",
  /**
   * Cash physically deposited at, or drawn from, the bank.
   *
   * The only movement with no compta détaillée line behind it: it is not a
   * recette or a dépense, it is the same euros changing container, so posting it
   * to the ledger would inflate both totals and make the Bilan lie. Needs its
   * own type because it is also the only movement that legitimately puts the
   * caisse and the bank out of step with the ledger taken one side at a time,
   * which is what the contrôle screen has to account for.
   *
   * Created through the ordinary movement endpoint, like DEPOSIT or WITHDRAWAL.
   * Nothing about it needs a dedicated route: `direction` already says which way
   * the money went.
   */
  BANQUE = "BANQUE",
}

/**
 * A movement on the books' caisse: an entry, a withdrawal, an initial balance,
 * a deposit, a cotisation receipt or a permanence receipt. The caisse is not
 * named because there is only one, and it is created on first use.
 */
export class CreateCashMovementDto {
  @ApiProperty()
  @IsDateString()
  date!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  description!: string;

  @ApiProperty({ enum: CashMovementType })
  @IsEnum(CashMovementType)
  type!: CashMovementType;

  @ApiProperty({ example: 50 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @ApiProperty({ enum: ["IN", "OUT"], description: "IN = entrée d'argent, OUT = sortie" })
  @IsIn(["IN", "OUT"])
  direction!: "IN" | "OUT";
}

export class UpdateCashMovementDto extends PartialType(CreateCashMovementDto) {}

export class CashMovementQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ enum: CashMovementType })
  @IsOptional()
  @IsEnum(CashMovementType)
  type?: CashMovementType;
}

/** The books' caisse, as the page header reads it. */
export interface CashSummary {
  /** Sum of amount_in - amount_out across every live movement. */
  balance: string;
  /** Date of the most recent movement, or null if there is none yet. */
  lastMovementDate: string | null;
}

export interface CashMovementListRow {
  id: string;
  date: string;
  description: string;
  type: CashMovementType;
  amountIn: string;
  amountOut: string;
  createdBy: string | null;
  createdAt: string;
  /** Display name of the author, null for a system write or a pre-audit row. */
  createdByName: string | null;
  updatedByName: string | null;
  /** Cumulative balance through this row. */
  runningBalance: string;
}
