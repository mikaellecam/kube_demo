import {
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from "class-validator";
import type { WrittenContent } from "../entities/event-project-document.schema";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { BooleanQuery } from "@common/dto/boolean-query";

/** Multipart fields sent with the first file. Booleans arrive as strings. */
export class CreateProjectDocumentDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  category?: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ description: "Bureau and the project's responsables only" })
  @IsOptional()
  @BooleanQuery()
  @IsBoolean()
  restricted?: boolean;
}

export class UpdateProjectDocumentDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ maxLength: 60, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(60)
  category?: string | null;

  @ApiPropertyOptional({ maxLength: 2000, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  restricted?: boolean;
}

/** Multipart field sent with a new version. */
export class AddProjectDocumentVersionDto {
  @ApiPropertyOptional({ maxLength: 300, description: "Why this version exists" })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

/** A document written in the dashboard (GENERAL-166). JSON body, not multipart. */
export class CreateWrittenDocumentDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  category?: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ description: "Bureau and the project's responsables only" })
  @IsOptional()
  @IsBoolean()
  restricted?: boolean;

  @ApiPropertyOptional({ description: "TipTap JSON to start from; empty document when omitted" })
  @IsOptional()
  @IsObject()
  content?: WrittenContent;
}

export class SaveWrittenContentDto {
  @ApiProperty({ description: "TipTap JSON: { type: 'doc', content: [...] }" })
  @IsObject()
  content!: WrittenContent;

  @ApiProperty({ description: "The revision the editor loaded; a different current one is a 409" })
  @IsInt()
  @Min(0)
  baseRevision!: number;
}

/** A document started from a template (GENERAL-167): the template's content, the project's fields filled in. */
export class CreateFromTemplateDto {
  @ApiProperty()
  @IsUUID()
  templateId!: string;

  @ApiPropertyOptional({ maxLength: 200, description: "Defaults to the template's title" })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  category?: string;

  @ApiPropertyOptional({ description: "Bureau and the project's responsables only" })
  @IsOptional()
  @IsBoolean()
  restricted?: boolean;
}

export class CreateDocumentTemplateDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ description: "TipTap JSON to start from; empty when omitted" })
  @IsOptional()
  @IsObject()
  content?: WrittenContent;
}

export class UpdateDocumentTemplateDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(500)
  description?: string | null;
}
