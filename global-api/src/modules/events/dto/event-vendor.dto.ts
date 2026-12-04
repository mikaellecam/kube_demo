import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from "@nestjs/swagger";
import {
  eventVendorDealStatusEnum,
  type EventVendorDealStatus,
} from "../entities/event-vendor.schema";

const STATUSES = eventVendorDealStatusEnum.enumValues;
const AMOUNT = { maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false };

export class CreateVendorDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ maxLength: 60, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(60)
  category?: string | null;

  @ApiPropertyOptional({ maxLength: 120, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(120)
  contactName?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== "")
  @IsEmail()
  @MaxLength(200)
  email?: string | null;

  @ApiPropertyOptional({ maxLength: 40, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(40)
  phone?: string | null;

  @ApiPropertyOptional({ maxLength: 300, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(300)
  website?: string | null;

  @ApiPropertyOptional({ maxLength: 4000, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(4000)
  notes?: string | null;

  @ApiPropertyOptional({ maxLength: 4000, nullable: true, description: "Bureau only" })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(4000)
  restrictedNotes?: string | null;
}

export class UpdateVendorDto extends PartialType(CreateVendorDto) {}

export class CreateVendorDealDto {
  @ApiProperty()
  @IsUUID()
  vendorId!: string;

  @ApiPropertyOptional({ maxLength: 300, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(300)
  service?: string | null;

  @ApiPropertyOptional({ enum: STATUSES, default: "QUOTE_REQUESTED" })
  @IsOptional()
  @IsIn(STATUSES)
  status?: EventVendorDealStatus;

  @ApiPropertyOptional({
    description: "Euros, two decimals at most, informational",
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsNumber(AMOUNT)
  @Min(0)
  @Max(99_999_999.99)
  amount?: number | null;

  @ApiPropertyOptional({
    description: "Euros, two decimals at most, informational",
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsNumber(AMOUNT)
  @Min(0)
  @Max(99_999_999.99)
  deposit?: number | null;

  @ApiPropertyOptional({ description: "A project document: the quote or contract", nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  documentId?: string | null;

  @ApiPropertyOptional({ maxLength: 4000, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(4000)
  notes?: string | null;

  @ApiPropertyOptional({ description: "Bureau and the project's responsables only" })
  @IsOptional()
  @IsBoolean()
  restricted?: boolean;
}

/** The vendor of a deal does not change: a different vendor is a different deal. */
export class UpdateVendorDealDto extends PartialType(
  OmitType(CreateVendorDealDto, ["vendorId"] as const),
) {}
