import { Type } from "class-transformer";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsArray,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from "class-validator";

export const AUDIENCE_KINDS = ["all", "cohort", "event", "org", "pole", "subscribers"] as const;

/** Flat audience spec; the AudienceService validates the per-kind required fields. */
export class AudienceDto {
  @ApiProperty({ enum: AUDIENCE_KINDS })
  @IsIn(AUDIENCE_KINDS)
  kind!: (typeof AUDIENCE_KINDS)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  filiereId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  promotion?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  eventId?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  statuses?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  orgId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  poleId?: string;
}

export class PreviewAudienceDto {
  @ApiProperty({ type: AudienceDto })
  @ValidateNested()
  @Type(() => AudienceDto)
  audience!: AudienceDto;
}

export class BroadcastDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  title!: string;

  @ApiProperty({ maxLength: 1000 })
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  body!: string;

  @ApiPropertyOptional({ default: "announcement" })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  category?: string;

  @ApiPropertyOptional({ description: "Deep-link payload, e.g. { eventId }" })
  @IsOptional()
  @IsObject()
  data?: Record<string, unknown>;

  @ApiProperty({ type: AudienceDto })
  @ValidateNested()
  @Type(() => AudienceDto)
  audience!: AudienceDto;
}
