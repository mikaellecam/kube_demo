import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { Type } from "class-transformer";
import { CotisantPaymentMethod, CotisationType } from "./cotisant.dto";
import { PROMOTIONS } from "../services/cotisation-import-parse";
import type { MatchCandidate } from "@modules/students/services/student-match";
import type { CotisationSkippedRow, DateSection } from "../services/cotisation-import-parse";

const NAME_MODES = ["SPLIT", "FULL"] as const;
const FULL_NAME_ORDERS = ["LAST_FIRST", "FIRST_LAST"] as const;
const MANDATE_RE = /^\d{4}-\d{4}$/;

export const IMPORT_DECISIONS = ["PENDING", "ATTACH", "CREATE", "SKIP"] as const;
export type ImportDecision = (typeof IMPORT_DECISIONS)[number];

export const IMPORT_OUTCOMES = ["PENDING", "IMPORTED", "DUPLICATE", "SKIPPED", "FAILED"] as const;
export type ImportOutcome = (typeof IMPORT_OUTCOMES)[number];

/**
 * The column mapping, carried as multipart text fields alongside the file.
 *
 * Every field is optional at the DTO layer even though a commit needs a coherent
 * set, because the same shape serves detection (no mapping yet) and commit.
 * Coherence is asserted in the service, where one message can explain what is
 * missing instead of five independent field errors. Same arrangement as
 * `TdMappingDto`.
 */
export class CotisationMappingDto {
  @ApiPropertyOptional({ description: "Restrict the import to one tab." })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  sheetName?: string;

  @ApiPropertyOptional({
    description: "Column carrying the section dates (a date appears once, rows below inherit it).",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  dateColumn?: string;

  @ApiPropertyOptional({ enum: NAME_MODES })
  @IsOptional()
  @IsIn(NAME_MODES)
  nameMode?: (typeof NAME_MODES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  firstNameColumn?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  lastNameColumn?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  fullNameColumn?: string;

  @ApiPropertyOptional({ enum: FULL_NAME_ORDERS })
  @IsOptional()
  @IsIn(FULL_NAME_ORDERS)
  fullNameOrder?: (typeof FULL_NAME_ORDERS)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  promotionColumn?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  phoneColumn?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  paymentMethodColumn?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cotisationTypeColumn?: string;

  /**
   * Corrections to the detected date blocks, as a JSON string because this
   * travels in a multipart form: `[{"fromRow":2,"date":"2026-09-05"}]`.
   * `fromRow` is the section's first source line, which is what the preview
   * shows the reviewer.
   */
  @ApiPropertyOptional({
    description: 'JSON: [{"fromRow":2,"date":"2026-09-05"}]. Corrects a detected date block.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  dateOverrides?: string;
}

/** Commit: the mapping, plus what the import is filed under. */
export class CreateCotisationImportDto extends CotisationMappingDto {
  @ApiProperty({ example: "Cotisations rentrée 2026" })
  @IsString()
  @Length(1, 160)
  label!: string;

  @ApiProperty({ example: "2026-2027" })
  @IsString()
  @Matches(MANDATE_RE, { message: "L'année de mandat doit être au format AAAA-AAAA." })
  mandateYear!: string;
}

export class UpdateCotisationImportDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 160)
  label?: string;

  @ApiPropertyOptional({
    description: "The kill switch on the mobile cotisation claim for this import.",
  })
  @IsOptional()
  @IsBoolean()
  selfClaimEnabled?: boolean;
}

/**
 * One reviewer decision, plus any correction to what the parser read.
 *
 * Setting `decision` back to PENDING is the undo the triage queue uses, so it is
 * an accepted value rather than an error.
 */
export class UpdateCotisationImportRowDto {
  @ApiPropertyOptional({ enum: IMPORT_DECISIONS })
  @IsOptional()
  @IsIn(IMPORT_DECISIONS)
  decision?: ImportDecision;

  @ApiPropertyOptional({ description: "Required when decision is ATTACH." })
  @IsOptional()
  @IsUUID()
  studentId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 120)
  firstName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 120)
  lastName?: string;

  @ApiPropertyOptional({ enum: PROMOTIONS, nullable: true })
  @IsOptional()
  @IsIn([...PROMOTIONS, null])
  promotion?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string | null;

  @ApiPropertyOptional({ enum: CotisantPaymentMethod })
  @IsOptional()
  @IsEnum(CotisantPaymentMethod)
  paymentMethod?: CotisantPaymentMethod;

  @ApiPropertyOptional({ enum: CotisationType, nullable: true })
  @IsOptional()
  @IsEnum(CotisationType)
  cotisationType?: CotisationType | null;

  @ApiPropertyOptional({ description: "ISO date (YYYY-MM-DD)." })
  @IsOptional()
  @IsDateString()
  paidOn?: string;

  /**
   * A school address the reviewer KNOWS, never one derived from the name.
   * It is written to `students.school_email`, which is the resolver's matching
   * key, so an unproven guess there would let the real owner of that address
   * fuse onto this person's record later.
   */
  @ApiPropertyOptional({ description: "Only an address the reviewer actually knows." })
  @IsOptional()
  @IsEmail()
  schoolEmail?: string;
}

export class CotisationImportRowQueryDto {
  @ApiPropertyOptional({ enum: IMPORT_DECISIONS })
  @IsOptional()
  @IsIn(IMPORT_DECISIONS)
  decision?: ImportDecision;

  @ApiPropertyOptional({ enum: IMPORT_OUTCOMES })
  @IsOptional()
  @IsIn(IMPORT_OUTCOMES)
  outcome?: ImportOutcome;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class CommitCotisationImportDto {
  /**
   * How many rows this call should process.
   *
   * The commit is chunked because each row triggers a batch recompute and an
   * awaited treasury event, so ~300 in one request would risk a proxy timeout.
   * The dashboard loops until `remaining` reaches zero.
   */
  @ApiPropertyOptional({ default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

// ── Response shapes ────────────────────────────────────────────────────────

export interface CotisationSheetSummaryDto {
  name: string;
  headers: string[];
  rowCount: number;
  /** First few rows, so the mapping can be checked against real values. */
  sampleRows: Record<string, string>[];
}

export interface CotisationPreviewDto {
  rowCount: number;
  sections: DateSection[];
  /** Rows falling in a block with no date. A commit is refused while this is > 0. */
  undatedCount: number;
  /** Rows with no usable payment method, which could never reach the ledger. */
  missingMethodCount: number;
  duplicates: string[];
  skipped: CotisationSkippedRow[];
}

export interface CotisationParseResultDto {
  sheets: CotisationSheetSummaryDto[];
  suggested: Record<string, unknown>;
  /** Present only when the request carried a mapping. */
  preview?: CotisationPreviewDto;
}

export interface CotisationImportDto {
  id: string;
  label: string;
  sourceFilename: string | null;
  mandateYear: string;
  status: string;
  rowCount: number;
  selfClaimEnabled: boolean;
  counts: Record<ImportDecision | ImportOutcome, number>;
  /** Decided but not yet recorded. This, not `counts`, is what is left to do. */
  ready: { ATTACH: number; CREATE: number; SKIP: number };
  createdAt: string;
}

export interface CotisationImportRowDto {
  id: string;
  importId: string;
  sheetName: string;
  sourceRow: number;
  firstName: string;
  lastName: string;
  promotion: string | null;
  phone: string | null;
  paymentMethod: CotisantPaymentMethod | null;
  cotisationType: CotisationType | null;
  paidOn: string | null;
  schoolEmail: string | null;
  candidates: MatchCandidate[];
  warnings: string[];
  decision: ImportDecision;
  decidedStudentId: string | null;
  /**
   * The student an ATTACH row will land on, joined rather than read out of
   * `candidates`: the reviewer can pick somebody through the search box who was
   * never scored as a candidate, and the pre-commit recap must still name them.
   */
  decidedStudent: {
    id: string;
    firstName: string;
    lastName: string;
    promotion: string | null;
  } | null;
  outcome: ImportOutcome;
  cotisantId: string | null;
  error: string | null;
  raw: Record<string, string>;
}

export interface CommitResultDto {
  processed: number;
  remaining: number;
  imported: number;
  duplicates: number;
  skipped: number;
  failed: number;
  status: string;
}

/**
 * The mobile "réclamer ma cotisation" body.
 *
 * The number the student wrote at the permanence desk. Loose validation on
 * purpose: `samePhone` normalises both sides down to the last nine digits, so
 * every way a person writes their own number is accepted and only the digits
 * are compared.
 */
export class ClaimCotisationDto {
  @ApiProperty({ example: "06 12 34 56 78" })
  @IsString()
  @Matches(/^[+0-9 .\-()]{8,25}$/, { message: "Numéro de téléphone invalide." })
  phone!: string;
}
