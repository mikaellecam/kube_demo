import {
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import { Type } from "class-transformer";

const MANDATE_RE = /^\d{4}-\d{4}$/;

export class CreateBudgetDto {
  @ApiProperty({ example: "Ovalies" })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ description: "Spending entity to allocate budget to" })
  @IsUUID()
  spendingEntityId!: string;

  @ApiProperty({ example: 5000 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  allocatedAmount!: number;

  @ApiProperty({ example: "2026-2027", description: "Mandate year as YYYY-YYYY" })
  @IsString()
  @Matches(MANDATE_RE, { message: "Mandate year must be YYYY-YYYY" })
  mandateYear!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comments?: string;
}

export class UpdateBudgetDto extends PartialType(CreateBudgetDto) {}

export class BudgetQueryDto {
  @ApiPropertyOptional({ example: "2026-2027" })
  @IsOptional()
  @IsString()
  @Matches(MANDATE_RE)
  mandateYear?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  spendingEntityId?: string;
}

export interface BudgetWithEntity {
  id: string;
  name: string;
  spendingEntityId: string | null;
  allocatedAmount: string;
  mandateYear: string;
  comments: string | null;
  createdAt: string;
  updatedAt: string;
  /** Resolved at read time for display convenience. */
  spendingEntityName: string | null;
  parentOrgName: string | null;
}
