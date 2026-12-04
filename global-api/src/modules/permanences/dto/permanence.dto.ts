import {
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { PaymentMethod } from "@modules/treasury/transactions/dto/transaction.dto";

export enum PermanenceParticipantStatus {
  ACCEPTED = "ACCEPTED",
  WAITLIST = "WAITLIST",
}

export class RecordPaymentDto {
  @ApiProperty({ description: "The participant handing over the money." })
  @IsUUID()
  participantId!: string;

  @ApiPropertyOptional({
    description:
      "Amount in EUR. Defaults to the participant's expected amount. Any deviation requires `notes`.",
    example: 15,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount?: number;

  @ApiProperty({ enum: PaymentMethod })
  @IsEnum(PaymentMethod)
  paymentMethod!: PaymentMethod;

  @ApiPropertyOptional({
    description: "Required when the amount differs from what was expected.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class UpdateParticipantDto {
  @ApiPropertyOptional({
    description:
      "Attach this line to a real student record. The import never does this on its own.",
  })
  @IsOptional()
  @IsUUID()
  studentId?: string;

  @ApiPropertyOptional({ enum: PermanenceParticipantStatus })
  @IsOptional()
  @IsEnum(PermanenceParticipantStatus)
  status?: PermanenceParticipantStatus;

  @ApiPropertyOptional({ example: 15 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  expectedAmount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export enum NameMode {
  SPLIT = "SPLIT",
  FULL = "FULL",
}

export enum NameOrder {
  LAST_FIRST = "LAST_FIRST",
  FIRST_LAST = "FIRST_LAST",
}

/**
 * The column layout, posted alongside the file on both the preview and the
 * commit. Every field optional: the server suggests a mapping from the headers
 * and the form only overlays what the human changed.
 */
export class ParticipantMappingDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  sheetName?: string;

  @ApiPropertyOptional({ enum: NameMode })
  @IsOptional()
  @IsEnum(NameMode)
  nameMode?: NameMode;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  firstNameColumn?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  lastNameColumn?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  fullNameColumn?: string;

  @ApiPropertyOptional({ enum: NameOrder })
  @IsOptional()
  @IsEnum(NameOrder)
  nameOrder?: NameOrder;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  promotionColumn?: string;
}

export class CommitParticipantImportDto extends ParticipantMappingDto {
  @ApiPropertyOptional({
    enum: PermanenceParticipantStatus,
    description: "Applied to every row in this run. Import the accepted tab, then the waitlist.",
  })
  @IsOptional()
  @IsEnum(PermanenceParticipantStatus)
  status?: PermanenceParticipantStatus;

  @ApiPropertyOptional({
    description:
      "Stamped onto every participant created by this run. Snapshotted per row rather than read from a setting, so editing a price later cannot rewrite history.",
    example: 15,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  expectedAmount?: number;
}

export class AddParticipantDto {
  @ApiProperty({ example: "Camille" })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  firstName!: string;

  @ApiProperty({ example: "Lebrun" })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  lastName!: string;

  @ApiPropertyOptional({ example: "3A" })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  promotion?: string;

  @ApiPropertyOptional({ enum: PermanenceParticipantStatus })
  @IsOptional()
  @IsEnum(PermanenceParticipantStatus)
  status?: PermanenceParticipantStatus;

  @ApiPropertyOptional({ example: 15 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  expectedAmount?: number;
}
