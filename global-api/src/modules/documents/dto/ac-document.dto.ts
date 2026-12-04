import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { Type } from "class-transformer";
import { BooleanQuery } from "@common/dto/boolean-query";

export const DOCUMENT_SCOPES = ["MANDATE", "PERMANENT"] as const;
export type DocumentScope = (typeof DOCUMENT_SCOPES)[number];

export class AcDocumentQueryDto {
  @ApiPropertyOptional({ description: "Target org. Required for BDE staff, ignored for an A&C." })
  @IsOptional()
  @IsUUID()
  orgId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  mandateId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  assemblyId?: string;

  @ApiPropertyOptional({ description: "Include documents whose mandate has ended." })
  @IsOptional()
  @BooleanQuery()
  @IsBoolean()
  includeArchived?: boolean;
}

export class CreateAcDocumentDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty()
  @IsUUID()
  categoryId!: string;

  @ApiPropertyOptional({ description: 'Free label, used under the "autre" category.' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  customCategory?: string;

  @ApiProperty({ enum: DOCUMENT_SCOPES })
  @IsIn(DOCUMENT_SCOPES)
  scope!: DocumentScope;

  @ApiPropertyOptional({ description: "Required when scope is MANDATE, rejected when PERMANENT." })
  @IsOptional()
  @IsUUID()
  mandateId?: string;

  @ApiPropertyOptional({ description: "Optionally file it against an assemblée at once." })
  @IsOptional()
  @IsUUID()
  assemblyId?: string;
}

export class UpdateAcDocumentDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  customCategory?: string | null;

  @ApiPropertyOptional({ enum: DOCUMENT_SCOPES })
  @IsOptional()
  @IsIn(DOCUMENT_SCOPES)
  scope?: DocumentScope;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsUUID()
  mandateId?: string | null;
}

export class AddAcDocumentVersionDto {
  @ApiPropertyOptional({ description: "Why this version exists." })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** Carry one document forward into another term, bytes included. */
export class CopyAcDocumentDto {
  @ApiPropertyOptional({ description: "Target term. Omit to produce a PERMANENT copy." })
  @IsOptional()
  @IsUUID()
  mandateId?: string;

  @ApiPropertyOptional({ description: "Defaults to the source document's title." })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;
}

/** Roll a whole term's filing structure forward at passation. */
export class CopyMandateDocumentsDto {
  @ApiProperty()
  @IsUUID()
  fromMandateId!: string;

  @ApiProperty()
  @IsUUID()
  toMandateId!: string;

  @ApiPropertyOptional({
    description:
      "Copy the files too. False (the default) creates empty placeholders, a to-do list for the incoming bureau.",
  })
  @IsOptional()
  @BooleanQuery()
  @IsBoolean()
  includeFiles?: boolean;
}

export class AttachAssemblyDto {
  @ApiProperty()
  @IsUUID()
  assemblyId!: string;
}

export interface AcDocumentVersionDto {
  id: string;
  version: number;
  filename: string;
  mimeType: string;
  fileSize: number;
  note: string | null;
  uploadedBy: string;
  /** Resolved from `user`. Null when no person is behind the row any more. */
  uploadedByName: string | null;
  uploadedAt: Date;
}

export interface AcDocumentDto {
  id: string;
  orgId: string;
  title: string;
  description: string | null;
  categoryId: string;
  categoryName: string | null;
  categorySlug: string | null;
  customCategory: string | null;
  scope: DocumentScope;
  mandateId: string | null;
  mandateYear: string | null;
  assemblyIds: string[];
  systemLocked: boolean;
  copiedFromId: string | null;
  /** Derived from the mandate's passation date. Never a stored flag. */
  isArchived: boolean;
  /** Null for a placeholder created by a mandate roll with no file yet. */
  currentVersion: AcDocumentVersionDto | null;
  versionCount: number;
  createdAt: Date;
  archivedAt: Date | null;
}

export class CreateDocumentCategoryDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @ApiProperty({ description: "Immutable key. Lowercase, digits and hyphens." })
  @IsString()
  @Matches(/^[a-z0-9-]+$/, {
    message: "L'identifiant ne peut contenir que des minuscules, des chiffres et des tirets.",
  })
  @MaxLength(60)
  slug!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class UpdateDocumentCategoryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;
}
