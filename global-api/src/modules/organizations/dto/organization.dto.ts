import {
  ArrayMaxSize,
  ArrayMinSize,
  IsEmail,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  MinLength,
  MaxLength,
  ValidateNested,
  Matches,
} from "class-validator";
import { Type } from "class-transformer";
import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import { PaginationQueryDto } from "@common/dto/pagination.dto";

export enum OrganizationType {
  UMBRELLA = "UMBRELLA",
  CLUB = "CLUB",
  ASSOCIATION = "ASSOCIATION",
}

export enum OrganizationStatus {
  ACTIVE = "ACTIVE",
  ARCHIVED = "ARCHIVED",
}

export class OrganizationLegalInfoDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  postalCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  siren?: string;
}

export class CreateOrganizationDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({
    description: "URL-safe identifier (lowercase, hyphens). Auto-generated if omitted.",
  })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: "slug must be lowercase alphanumeric with hyphens",
  })
  slug?: string;

  @ApiProperty({ enum: OrganizationType })
  @IsEnum(OrganizationType)
  type!: OrganizationType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  contactEmail?: string;

  @ApiPropertyOptional({ type: OrganizationLegalInfoDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => OrganizationLegalInfoDto)
  legalInfo?: OrganizationLegalInfoDto;
}

export class UpdateOrganizationDto extends PartialType(CreateOrganizationDto) {
  @ApiPropertyOptional({ enum: OrganizationStatus })
  @IsOptional()
  @IsEnum(OrganizationStatus)
  status?: OrganizationStatus;
}

export class BulkOrganizationItemDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: [OrganizationType.CLUB, OrganizationType.ASSOCIATION] })
  @IsIn([OrganizationType.CLUB, OrganizationType.ASSOCIATION], {
    message: "type must be CLUB or ASSOCIATION (UMBRELLA is not allowed in bulk import)",
  })
  type!: OrganizationType.CLUB | OrganizationType.ASSOCIATION;
}

export class BulkCreateOrganizationsDto {
  @ApiProperty({ type: [BulkOrganizationItemDto] })
  @ValidateNested({ each: true })
  @Type(() => BulkOrganizationItemDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  items!: BulkOrganizationItemDto[];
}

export interface BulkCreateOrganizationsError {
  index: number;
  name: string;
  reason: "duplicate-in-payload" | "duplicate-name" | "duplicate-slug";
}

export class OrganizationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: OrganizationType })
  @IsOptional()
  @IsEnum(OrganizationType)
  type?: OrganizationType;

  @ApiPropertyOptional({ enum: OrganizationStatus })
  @IsOptional()
  @IsEnum(OrganizationStatus)
  status?: OrganizationStatus;

  @ApiPropertyOptional({ description: "Substring match on name (case-insensitive)" })
  @IsOptional()
  @IsString()
  search?: string;
}
