import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** Mirrors the carte / A&C category admin — kept local to avoid a cross-module DTO dep. */
export enum CategoryListStatus {
  ACTIVE = "ACTIVE",
  ARCHIVED = "ARCHIVED",
  ALL = "ALL",
}

export class CategoryListQueryDto {
  @ApiPropertyOptional({ enum: CategoryListStatus, default: CategoryListStatus.ACTIVE })
  @IsOptional()
  @IsEnum(CategoryListStatus)
  status?: CategoryListStatus;
}

export class CreatePartnerCategoryDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @ApiPropertyOptional({
    description: "Stable filter key (kebab-case). Auto-derived from the name when omitted.",
  })
  @IsOptional()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { message: "Le slug doit être en kebab-case" })
  slug?: string;

  @ApiPropertyOptional({ description: "Display order in the picker and the mobile filter chips." })
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

/** Slug is intentionally absent — it is immutable once created. */
export class UpdatePartnerCategoryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}
