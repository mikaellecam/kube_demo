import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export enum ReportExportFormat {
  PDF = "pdf",
  XLSX = "xlsx",
  JSON = "json",
}

export class BilanQueryDto {
  @ApiPropertyOptional({ example: "2026-02-01" })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ example: "2026-12-31" })
  @IsOptional()
  @IsDateString()
  to?: string;
}

export class MandateReportQueryDto {
  @ApiPropertyOptional({ example: "2026-2027" })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{4}$/)
  mandateYear?: string;

  @ApiPropertyOptional({ enum: ReportExportFormat, default: ReportExportFormat.JSON })
  @IsOptional()
  @IsEnum(ReportExportFormat)
  format?: ReportExportFormat;
}

export class AccountStatementQueryDto {
  @ApiPropertyOptional({
    description: "Organization to roll up — covers all its spending entities",
  })
  @IsOptional()
  @IsUUID()
  orgId?: string;

  @ApiPropertyOptional({ description: "BDE pôle to roll up — covers every line carrying it" })
  @IsOptional()
  @IsUUID()
  bdePoleId?: string;

  @ApiPropertyOptional({ description: "Specific spending entity to limit the statement to" })
  @IsOptional()
  @IsUUID()
  spendingEntityId?: string;

  @ApiPropertyOptional({ example: "2026-09-01" })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ example: "2026-12-31" })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ enum: ReportExportFormat, default: ReportExportFormat.JSON })
  @IsOptional()
  @IsEnum(ReportExportFormat)
  format?: ReportExportFormat;
}

/** GENERAL-237: mail one month's relevé to each selected A&C. */
export class SendBilanMailDto {
  @ApiProperty({ example: "2026-10", description: "Calendar month, YYYY-MM" })
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: "Le mois doit être au format AAAA-MM." })
  month!: string;

  @ApiProperty({ description: "Mail subject. {club} is replaced by the org's name." })
  @IsString()
  @IsNotEmpty({ message: "Le titre du mail est requis." })
  @MaxLength(200)
  // One header line: a newline in a subject is a header injection attempt.
  @Matches(/^[^\r\n]*$/, { message: "Le titre du mail tient sur une ligne." })
  subject!: string;

  @ApiProperty({ description: "Plain-text body. {club} is replaced by the org's name." })
  @IsString()
  @IsNotEmpty({ message: "Le corps du mail est requis." })
  @MaxLength(10000)
  body!: string;

  @ApiProperty({ type: [String], description: "CLUB or ASSOCIATION org ids" })
  @IsArray()
  @ArrayNotEmpty({ message: "Sélectionner au moins un club." })
  @ArrayUnique()
  // Bounds a single request's Brevo bill to roughly the A&C count.
  @ArrayMaxSize(200)
  @IsUUID("all", { each: true })
  orgIds!: string[];
}

export type BilanMailStatus = "sent" | "no_email" | "failed";

export interface BilanMailResult {
  orgId: string;
  orgName: string;
  status: BilanMailStatus;
}

export interface BilanMailResponse {
  month: string;
  results: BilanMailResult[];
}

/** Aggregated by spending_entity_id over the given filter window. */
export interface BilanEntityRow {
  spendingEntityId: string | null;
  entityName: string;
  entityKind: "ORG_LINE" | "EVENT" | "AD_HOC" | "UNCATEGORIZED";
  parentOrgId: string | null;
  parentOrgName: string | null;
  /** The BDE pôle the line belongs to, when it does. Only ever set under the BDE. */
  bdePoleId: string | null;
  bdePoleName: string | null;
  income: string;
  expense: string;
  net: string;
}

export interface BilanGroup {
  parentOrgId: string | null;
  parentOrgName: string;
  income: string;
  expense: string;
  net: string;
  entities: BilanEntityRow[];
}

export interface BilanResponse {
  from: string | null;
  to: string | null;
  totals: { income: string; expense: string; net: string };
  groups: BilanGroup[];
}

/** One spending entity's recettes and dépenses over a BDE mandate window. */
export interface MandateReportRow {
  spendingEntityId: string | null;
  entityName: string;
  parentOrgName: string | null;
  bdePoleName: string | null;
  income: string;
  expense: string;
  /** Recettes minus dépenses. */
  difference: string;
}

export interface MandateReportResponse {
  mandateYear: string;
  rows: MandateReportRow[];
  totals: {
    income: string;
    expense: string;
    difference: string;
  };
}

/**
 * Which date to square the books at. Defaults to today in the service, because
 * the common case is "where do I stand now" and the month-end check is the same
 * screen with a date typed into it.
 */
export class LedgerControlQueryDto {
  @ApiPropertyOptional({ example: "2026-09-30" })
  @IsOptional()
  @IsDateString()
  date?: string;
}
