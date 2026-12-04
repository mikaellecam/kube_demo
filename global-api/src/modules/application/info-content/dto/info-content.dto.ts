import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { IsUploadedMediaPath } from "@common/files/uploaded-media-path.validator";

/**
 * The menu + profile sections. Values double as the public URL slugs (mobile
 * routes, dashboard routes, API paths) and the DB enum values — keep in sync
 * with `infoContentCollectionEnum` in the schema.
 */
export const INFO_COLLECTIONS = [
  "avantages",
  "guides",
  "international",
  "chants",
  "pourquoi-cotiser",
  "avantages-carte",
] as const;
export type InfoCollection = (typeof INFO_COLLECTIONS)[number];

/** A single info card (list + detail share the same shape). */
export interface InfoContentItemDto {
  id: string;
  collection: InfoCollection;
  title: string;
  subtitle: string | null;
  emoji: string | null;
  imageUrl: string | null;
  body: string;
  sortOrder: number;
  isPublished: boolean;
}

/** `?collection=` filter on the admin list. */
export class InfoContentListQueryDto {
  @ApiProperty({ enum: INFO_COLLECTIONS })
  @IsIn(INFO_COLLECTIONS)
  collection!: InfoCollection;
}

export class CreateInfoContentDto {
  @ApiProperty({ enum: INFO_COLLECTIONS })
  @IsIn(INFO_COLLECTIONS)
  collection!: InfoCollection;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  title!: string;

  @ApiPropertyOptional({ description: "One-line description shown on the card." })
  @IsOptional()
  @IsString()
  @MaxLength(280)
  subtitle?: string;

  @ApiPropertyOptional({ description: "Emoji shown on the card when there is no cover image." })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  emoji?: string;

  @ApiPropertyOptional({ description: "Relative URL of the cover image (from POST .../image)." })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @IsUploadedMediaPath()
  imageUrl?: string;

  @ApiPropertyOptional({ description: "Markdown detail-page body." })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  body?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

/** Partial update. `collection` is immutable (an item never moves sections). */
export class UpdateInfoContentDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(280)
  subtitle?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(16)
  emoji?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @IsUploadedMediaPath()
  imageUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  body?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @ApiPropertyOptional({ description: "Manual card order (lower = first)." })
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

/** Full reorder of one collection: the ids in their new order. */
export class ReorderInfoContentDto {
  @ApiProperty({ enum: INFO_COLLECTIONS })
  @IsIn(INFO_COLLECTIONS)
  collection!: InfoCollection;

  @ApiProperty({
    type: [String],
    description: "All of the collection's item ids, in display order.",
  })
  @IsArray()
  @IsUUID("4", { each: true })
  orderedIds!: string[];
}
