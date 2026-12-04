import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { IsUploadedMediaPath } from "@common/files/uploaded-media-path.validator";
import { BooleanQuery } from "@common/dto/boolean-query";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** Up to this many categories per place (the map filter is a flat chip row). */
export const MAX_PLACE_CATEGORIES = 5;

const LAT = { min: -90, max: 90 } as const;
const LNG = { min: -180, max: 180 } as const;

/** A category reference as surfaced on a place (the filter key + label). */
export interface PlaceCategoryRefDto {
  id: string;
  slug: string;
  name: string;
  /** Map badge, so a client can draw each place without a second lookup. */
  icon: string;
  color: string;
  featured: boolean;
}

/** One marker as the mobile map consumes it (name/description/image resolved). */
export interface PlaceDto {
  id: string;
  source: "BDI" | "AC";
  /** Set ⇔ A&C place; lets the card link to the A&C detail page. */
  orgId: string | null;
  name: string;
  description: string | null;
  imageUrl: string | null;
  buildingCode: string | null;
  lat: number;
  lng: number;
  categories: PlaceCategoryRefDto[];
}

/** A row in the BDI places admin table (adds source + hidden state + raw fields). */
export interface PlaceAdminDto extends PlaceDto {
  isHidden: boolean;
  slug: string | null;
  /** The owning A&C's name when source = 'AC' (else null). */
  orgName: string | null;
}

/** An A&C org + its current map pin — feeds the BDI "place an A&C" picker. */
export interface AcOrgPlaceDto {
  orgId: string;
  name: string;
  slug: string;
  type: string;
  pin: {
    id: string;
    lat: number;
    lng: number;
    buildingCode: string | null;
    isHidden: boolean;
  } | null;
}

export class CreatePlaceDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ description: "Short description shown on the marker card." })
  @IsOptional()
  @IsString()
  @MaxLength(280)
  description?: string;

  @ApiPropertyOptional({ description: "Relative URL of the marker photo (from POST .../image)." })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @IsUploadedMediaPath()
  imageUrl?: string;

  @ApiPropertyOptional({ description: 'Building / room reference, e.g. "AB1-A300".' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  buildingCode?: string;

  @ApiPropertyOptional({ description: "Stable slug (kebab-case). Auto-derived when omitted." })
  @IsOptional()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { message: "Le slug doit être en kebab-case" })
  slug?: string;

  @ApiProperty({ description: "Latitude (-90..90)." })
  @IsNumber()
  @Min(LAT.min)
  @Max(LAT.max)
  lat!: number;

  @ApiProperty({ description: "Longitude (-180..180)." })
  @IsNumber()
  @Min(LNG.min)
  @Max(LNG.max)
  lng!: number;

  @ApiPropertyOptional({ type: [String], description: "place_category ids (≤5)." })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PLACE_CATEGORIES)
  @IsUUID("4", { each: true })
  categoryIds?: string[];
}

/** Partial update of a BDI standalone place. Categories are set via the dedicated endpoint. */
export class UpdatePlaceDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(280)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @IsUploadedMediaPath()
  imageUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  buildingCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(LAT.min)
  @Max(LAT.max)
  lat?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(LNG.min)
  @Max(LNG.max)
  lng?: number;
}

export class SetPlaceCategoriesDto {
  @ApiProperty({ type: [String], description: "Up to 5 place_category ids. Full replace." })
  @IsArray()
  @ArrayMaxSize(MAX_PLACE_CATEGORIES)
  @IsUUID("4", { each: true })
  categoryIds!: string[];
}

/** The A&C self-location payload — only the pin (+ optional room code). */
export class UpsertMyPlaceDto {
  @ApiProperty({ description: "Latitude (-90..90)." })
  @IsNumber()
  @Min(LAT.min)
  @Max(LAT.max)
  lat!: number;

  @ApiProperty({ description: "Longitude (-180..180)." })
  @IsNumber()
  @Min(LNG.min)
  @Max(LNG.max)
  lng!: number;

  @ApiPropertyOptional({ description: 'Building / room reference, e.g. "AB1-A300".' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  buildingCode?: string;
}

export enum PlaceSourceFilter {
  BDI = "BDI",
  AC = "AC",
}

/** Admin list filters. */
export class PlaceListQueryDto {
  @ApiPropertyOptional({ enum: PlaceSourceFilter })
  @IsOptional()
  @IsEnum(PlaceSourceFilter)
  source?: PlaceSourceFilter;

  @ApiPropertyOptional({ description: "Include hidden markers (default true for admin)." })
  @IsOptional()
  @BooleanQuery()
  @IsBoolean()
  includeHidden?: boolean;

  @ApiPropertyOptional({ description: "Filter to places carrying this category id." })
  @IsOptional()
  @IsUUID("4")
  categoryId?: string;
}
