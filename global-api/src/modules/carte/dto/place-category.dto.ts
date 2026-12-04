import {
  IsBoolean,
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

/** Shared with the A&C-categories admin — kept local to avoid a cross-module DTO dep. */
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

/** Shape only: which glyphs exist is the clients' business (unknown = default pin). */
const ICON_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

export class CreatePlaceCategoryDto {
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

  @ApiPropertyOptional({ description: "Display order in the picker and the map filter chips." })
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
  @ApiPropertyOptional({ description: "FontAwesome6 Solid glyph name for the map badge." })
  @IsOptional()
  @Matches(ICON_PATTERN, { message: "Icône invalide" })
  icon?: string;

  @ApiPropertyOptional({ description: "Badge colour, #RRGGBB." })
  @IsOptional()
  @Matches(COLOR_PATTERN, { message: "Couleur invalide (#RRGGBB)" })
  color?: string;

  @ApiPropertyOptional({ description: "Shown at every zoom on the app map." })
  @IsOptional()
  @IsBoolean()
  featured?: boolean;
}

/** Slug is intentionally absent — it is immutable once created. */
export class UpdatePlaceCategoryDto {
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
  @ApiPropertyOptional({ description: "FontAwesome6 Solid glyph name for the map badge." })
  @IsOptional()
  @Matches(ICON_PATTERN, { message: "Icône invalide" })
  icon?: string;

  @ApiPropertyOptional({ description: "Badge colour, #RRGGBB." })
  @IsOptional()
  @Matches(COLOR_PATTERN, { message: "Couleur invalide (#RRGGBB)" })
  color?: string;

  @ApiPropertyOptional({ description: "Shown at every zoom on the app map." })
  @IsOptional()
  @IsBoolean()
  featured?: boolean;
}
