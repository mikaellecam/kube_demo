import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";
import {
  IsUploadedMediaPath,
  IsUploadedMediaPathEach,
} from "@common/files/uploaded-media-path.validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { PaginationQueryDto } from "@common/dto/pagination.dto";

export const APP_SUBMISSION_KINDS = ["AC_PROFILE", "AC_DETAIL"] as const;
export const APP_SUBMISSION_STATUSES = ["DRAFT", "PENDING", "APPROVED", "REJECTED"] as const;
export type AppSubmissionKind = (typeof APP_SUBMISSION_KINDS)[number];
export type AppSubmissionStatus = (typeof APP_SUBMISSION_STATUSES)[number];

export const AC_LINK_KINDS = [
  "instagram",
  "site",
  "linkedin",
  "discord",
  "github",
  "autre",
] as const;
export type AcLinkKind = (typeof AC_LINK_KINDS)[number];

/** One external link on an A&C card (GENERAL-193). https only: the public site renders it. */
export class AcLinkDto {
  @ApiProperty({ enum: AC_LINK_KINDS })
  @IsIn(AC_LINK_KINDS)
  kind!: AcLinkKind;

  @ApiProperty({ maxLength: 500, description: "Absolute https URL" })
  @IsString()
  @MaxLength(500)
  @IsUrl(
    { protocols: ["https"], require_protocol: true, disallow_auth: true },
    { message: "Chaque lien doit être une adresse https valide." },
  )
  url!: string;
}

/** Whole-unit content an A&C authors for its mobile "card". */
export class AcProfilePayloadDto {
  @ApiPropertyOptional({ nullable: true, maxLength: 280 })
  @IsOptional()
  @IsString()
  @MaxLength(280)
  shortDescription?: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Logo URL (uploaded via the files service)" })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @IsUploadedMediaPath()
  logoUrl?: string | null;

  @ApiPropertyOptional({ type: [AcLinkDto], maxItems: 5 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => AcLinkDto)
  links?: AcLinkDto[];
}

/** Whole-unit content for an A&C detail page (carousel + body text). */
export class AcDetailPayloadDto {
  @ApiPropertyOptional({ type: [String], description: "Ordered carousel image URLs" })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(500, { each: true })
  @IsUploadedMediaPathEach()
  images?: string[];

  @ApiPropertyOptional({ description: "Body text (paragraphs separated by blank lines)" })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  mainText?: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "Cover image URL (uploaded via the files service)",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @IsUploadedMediaPath()
  coverUrl?: string | null;
}

/** Reason required when the BDE rejects a submission. */
export class RejectSubmissionDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}

/** Filters for the BDE review queue. */
export class SubmissionQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: APP_SUBMISSION_KINDS })
  @IsOptional()
  @IsIn(APP_SUBMISSION_KINDS)
  kind?: AppSubmissionKind;

  @ApiPropertyOptional({ enum: APP_SUBMISSION_STATUSES })
  @IsOptional()
  @IsIn(APP_SUBMISSION_STATUSES)
  status?: AppSubmissionStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  orgId?: string;
}
