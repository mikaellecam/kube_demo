import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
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
  ValidateNested,
} from "class-validator";
import { type ContactFieldType } from "../entities/contact-entry.schema";
import { CONTACT_FIELD_TYPES } from "../services/contact-fields";

export const CONTACT_CATEGORY_KINDS = ["EMERGENCY", "STANDARD"] as const;
export type ContactCategoryKind = (typeof CONTACT_CATEGORY_KINDS)[number];

// ── Output DTOs (the shape returned to clients) ──────────────────────────────

export interface ContactFieldDto {
  id: string;
  type: ContactFieldType;
  label: string | null;
  value: string;
  placeId: string | null;
}

export interface ContactEntryDto {
  id: string;
  categoryId: string;
  question: string;
  fields: ContactFieldDto[];
  sortOrder: number;
  isPublished: boolean;
}

export interface ContactCategoryDto {
  id: string;
  label: string;
  kind: ContactCategoryKind;
  sortOrder: number;
  isPublished: boolean;
}

/** A category with its (published, for the public tree) entries nested. */
export interface ContactCategoryWithEntriesDto extends ContactCategoryDto {
  entries: ContactEntryDto[];
}

/** The whole "À qui m'adresser ?" tree — one cache-able payload for the app. */
export interface ContactsTreeDto {
  categories: ContactCategoryWithEntriesDto[];
}

// ── Input DTOs ───────────────────────────────────────────────────────────────

/** One authored field block; ids are (re)assigned server-side on normalisation. */
export class ContactFieldInputDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  id?: string;

  @ApiProperty({ enum: CONTACT_FIELD_TYPES })
  @IsIn(CONTACT_FIELD_TYPES)
  type!: ContactFieldType;

  @ApiPropertyOptional({ description: "Optional caption; the app has a per-type default." })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  label?: string;

  @ApiProperty({ description: "Phone / email / URL / address / hours / free text." })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  value!: string;

  @ApiPropertyOptional({ description: "LOCATION only — links an on-campus carte place." })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  placeId?: string;
}

export class CreateContactCategoryDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  label!: string;

  @ApiPropertyOptional({ enum: CONTACT_CATEGORY_KINDS, default: "STANDARD" })
  @IsOptional()
  @IsIn(CONTACT_CATEGORY_KINDS)
  kind?: ContactCategoryKind;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class UpdateContactCategoryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  label?: string;

  @ApiPropertyOptional({ enum: CONTACT_CATEGORY_KINDS })
  @IsOptional()
  @IsIn(CONTACT_CATEGORY_KINDS)
  kind?: ContactCategoryKind;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @ApiPropertyOptional({ description: "Manual order (lower = first)." })
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class CreateContactEntryDto {
  @ApiProperty()
  @IsUUID("4")
  categoryId!: string;

  @ApiProperty({ description: "The student-voiced question / label." })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  question!: string;

  @ApiProperty({ type: [ContactFieldInputDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ContactFieldInputDto)
  fields!: ContactFieldInputDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

/** Partial update. `categoryId` is immutable — to move an entry, delete + recreate. */
export class UpdateContactEntryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  question?: string;

  @ApiPropertyOptional({ type: [ContactFieldInputDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ContactFieldInputDto)
  fields?: ContactFieldInputDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @ApiPropertyOptional({ description: "Manual order (lower = first)." })
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

/** `?categoryId=` filter on the admin entry list. */
export class ContactEntriesQueryDto {
  @ApiProperty()
  @IsUUID("4")
  categoryId!: string;
}

/** Full reorder of the categories: all active category ids in their new order. */
export class ReorderContactCategoriesDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @IsUUID("4", { each: true })
  orderedIds!: string[];
}

/** Full reorder of one category's entries. */
export class ReorderContactEntriesDto {
  @ApiProperty()
  @IsUUID("4")
  categoryId!: string;

  @ApiProperty({ type: [String] })
  @IsArray()
  @IsUUID("4", { each: true })
  orderedIds!: string[];
}
