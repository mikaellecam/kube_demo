import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";

/**
 * The legal documents the app can serve. Values double as URL slugs — see
 * `legal-document.schema.ts`. A real TS enum (rather than a union) so
 * `ParseEnumPipe` can validate the `:slug` path segment.
 */
export enum LegalDocumentSlug {
  PrivacyPolicy = "privacy-policy",
  Terms = "terms",
  LegalNotice = "legal-notice",
}

/**
 * Fallback headings for a document nobody has saved yet, so the dashboard editor
 * and the mobile screen both have something to show before the first save.
 */
export const LEGAL_DOCUMENT_DEFAULT_TITLES: Record<LegalDocumentSlug, string> = {
  [LegalDocumentSlug.PrivacyPolicy]: "Politique de confidentialité",
  [LegalDocumentSlug.Terms]: "Conditions générales d'utilisation",
  [LegalDocumentSlug.LegalNotice]: "Mentions légales",
};

/** A legal document, body included. */
export interface LegalDocumentDto {
  slug: LegalDocumentSlug;
  title: string;
  body: string;
  /** ISO date of the last save — the "Dernière mise à jour" line. Null = never authored. */
  updatedAt: string | null;
}

/** List entry: enough to render a row without shipping every document's body. */
export interface LegalDocumentSummaryDto {
  slug: LegalDocumentSlug;
  title: string;
  updatedAt: string;
}

export class UpdateLegalDocumentDto {
  @ApiPropertyOptional({ description: "Document heading shown in the app." })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ description: "Markdown body. Empty hides the document from students." })
  @IsOptional()
  @IsString()
  @MaxLength(50000)
  body?: string;
}

/** Swagger-only shape for the responses above (interfaces don't reach OpenAPI). */
export class LegalDocumentResponse implements LegalDocumentDto {
  @ApiProperty({ enum: LegalDocumentSlug }) slug!: LegalDocumentSlug;
  @ApiProperty() title!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ nullable: true, type: String }) updatedAt!: string | null;
}
