import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from "class-validator";
import type { CharterDeadlineReason, CharterState } from "@common/auth/charter-access";

export const CHARTER_STATUSES = ["PENDING", "ACTIVE", "REJECTED", "SUPERSEDED"] as const;
export type CharterStatusValue = (typeof CHARTER_STATUSES)[number];

/**
 * Who a charter is for. `organizations.type` minus UMBRELLA, which is the BDE
 * itself and signs nothing, and which the database refuses through
 * `ac_charter_templates_org_type_check`.
 */
export const CHARTER_ORG_TYPES = ["CLUB", "ASSOCIATION"] as const;
export type CharterOrgType = (typeof CHARTER_ORG_TYPES)[number];

/** Uploading the scan of a charter signed on paper by the president. */
export class SubmitAcCharterDto {
  @ApiProperty({ description: "The president who signed, as written on the paper." })
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  signedPresidentName!: string;

  @ApiPropertyOptional({ description: "The date written next to the signature." })
  @IsOptional()
  @IsISO8601()
  signedOn?: string;

  @ApiPropertyOptional({ description: "The term this signature belongs to." })
  @IsOptional()
  @IsUUID()
  mandateId?: string;
}

export class RejectAcCharterDto {
  @ApiProperty({
    description: "Shown to the organization. Required: a refusal without a reason is unactionable.",
  })
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason!: string;
}

export class PublishCharterTemplateDto {
  @ApiPropertyOptional({
    description:
      "Force every organization of this template's type still on an older version to re-sign by this date. Omit to let them renew at their own expiry.",
  })
  @IsOptional()
  @IsISO8601()
  resignBy?: string;
}

export class CreateCharterTemplateDto {
  @ApiProperty({
    enum: CHARTER_ORG_TYPES,
    description:
      "Which organizations sign this document. Clubs and associations each have their own series.",
  })
  @IsIn(CHARTER_ORG_TYPES)
  orgType!: CharterOrgType;

  @ApiProperty({ example: "Charte des associations 2026-2027" })
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  label!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class ExtendCharterDeadlineDto {
  @ApiProperty({ description: "The new date on which writes would stop." })
  @IsISO8601()
  extendedUntil!: string;

  @ApiProperty({ description: "Why. Recorded and shown in the audit log." })
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason!: string;
}

export class CharterTemplateQueryDto {
  @ApiPropertyOptional({
    enum: CHARTER_ORG_TYPES,
    description: "Narrow to one series. Omit for both.",
  })
  @IsOptional()
  @IsIn(CHARTER_ORG_TYPES)
  orgType?: CharterOrgType;
}

export class AcCharterQueryDto {
  @ApiPropertyOptional({ enum: CHARTER_STATUSES })
  @IsOptional()
  @IsIn(CHARTER_STATUSES)
  status?: CharterStatusValue;

  @ApiPropertyOptional({ enum: CHARTER_ORG_TYPES })
  @IsOptional()
  @IsIn(CHARTER_ORG_TYPES)
  orgType?: CharterOrgType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  orgId?: string;
}

export interface AcCharterDto {
  id: string;
  orgId: string;
  orgName: string | null;
  /** The signing organization's type, so the BDE queue can tell the two apart. */
  orgType: CharterOrgType | null;
  status: CharterStatusValue;
  templateId: string;
  templateVersion: number | null;
  templateLabel: string | null;
  /** True when this signature is against a template the BDE has since replaced. */
  templateOutdated: boolean;
  documentId: string;
  signedPresidentName: string;
  signedOn: string | null;
  mandateId: string | null;
  mandateYear: string | null;
  uploadedBy: string;
  uploadedAt: Date;
  validatedBy: string | null;
  validatedAt: Date | null;
  validUntil: string | null;
  forcedRenewal: boolean;
  rejectionReason: string | null;
  filename: string;
  mimeType: string;
}

export interface CharterTemplateDto {
  id: string;
  orgType: CharterOrgType;
  /** Numbered within `orgType`, so each series starts at 1. */
  version: number;
  label: string;
  filename: string;
  mimeType: string;
  fileSize: number;
  /** The editable Word copy, null when none was uploaded for this version. */
  docxFilename: string | null;
  docxSize: number | null;
  publishedAt: Date | null;
  resignBy: string | null;
  supersededAt: Date | null;
  publishedBy: string | null;
  notes: string | null;
  isCurrent: boolean;
}

/** What a club or association is told about its own compliance. */
export interface AcCharterStatusDto {
  state: CharterState;
  /**
   * The organization's own type, which decides WHICH charter it signs. Null for
   * the UMBRELLA row and for an org that could not be read; both are
   * NOT_APPLICABLE anyway.
   */
  orgType: CharterOrgType | null;
  requiresCharter: boolean;
  expiresOn: string | null;
  blocksOn: string | null;
  daysUntilExpiry: number | null;
  reason: CharterDeadlineReason | null;
  writeBlocked: boolean;
  /** The blank charter to download, when one is published. */
  templateId: string | null;
  templateLabel: string | null;
  /** Whether the blank charter can also be downloaded as a Word file. */
  templateHasDocx: boolean;
  /** The org's live charter, when it has one. */
  activeCharterId: string | null;
  /** A submission awaiting a BDE decision, which suspends the block. */
  pendingCharterId: string | null;
  /** Reason attached to the most recent refusal, so the org can fix it. */
  lastRejectionReason: string | null;
}

/** One row of the BDE compliance board. */
export interface AcCharterBoardRowDto extends AcCharterStatusDto {
  orgId: string;
  orgName: string;
  contactEmail: string | null;
  presidentName: string | null;
  mandateYear: string | null;
  lastSubmittedAt: Date | null;
  extensionUntil: string | null;
}
