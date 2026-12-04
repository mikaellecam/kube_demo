import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsISO8601, IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";

const MANDATE_YEAR = /^\d{4}-\d{4}$/;

/**
 * What goes in an officer name when the seat has to be filled but nobody is
 * named yet: the BDE bootstrap writes it for the trésorier when it names a
 * président, and `syncOfficer` writes it when a rôle is removed. A mandate may
 * not be left with an empty officer or its own PATCH refuses every later edit.
 *
 * Exported because it is not only a label: it is how the Accueil checklist tells
 * a named trésorier from a seat still waiting for one.
 */
export const OFFICER_UNNAMED = "Non renseigné";

export class AcMandateQueryDto {
  @ApiPropertyOptional({ description: "Target org. Required for BDE staff, ignored for an A&C." })
  @IsOptional()
  @IsUUID()
  orgId?: string;
}

export class CreateAcMandateDto {
  @ApiProperty({ example: "2026-2027" })
  @Matches(MANDATE_YEAR, { message: "L'année de mandat doit être au format AAAA-AAAA." })
  mandateYear!: string;

  @ApiPropertyOptional({ description: "Handover date. Leave empty while the term is running." })
  @IsOptional()
  @IsISO8601()
  passationDate?: string;

  @ApiPropertyOptional({ description: "Roster row of the president, when they have an account." })
  @IsOptional()
  @IsUUID()
  presidentMembershipId?: string;

  @ApiPropertyOptional({ description: "President's name, when they have no account yet." })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  presidentName?: string;

  @ApiPropertyOptional({ description: "Roster row of the treasurer, when they have an account." })
  @IsOptional()
  @IsUUID()
  treasurerMembershipId?: string;

  @ApiPropertyOptional({ description: "Treasurer's name, when they have no account yet." })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  treasurerName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

/**
 * Every field optional, and `passationDate` accepts an explicit null so a
 * mandate entered by mistake can be corrected back to "still running".
 *
 * There is deliberately no `passationRecordedAt` here. It is stamped by the
 * service and must never be settable from a request: the charter re-sign grace
 * is anchored on it, so a client that could write it could grant itself an
 * indefinite extension, or hand another org an instant block.
 */
export class UpdateAcMandateDto {
  @ApiPropertyOptional({ example: "2026-2027" })
  @IsOptional()
  @Matches(MANDATE_YEAR, { message: "L'année de mandat doit être au format AAAA-AAAA." })
  mandateYear?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsISO8601()
  passationDate?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsUUID()
  presidentMembershipId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  presidentName?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsUUID()
  treasurerMembershipId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  treasurerName?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;
}

export interface AcMandateDto {
  id: string;
  orgId: string;
  mandateYear: string;
  passationDate: string | null;
  passationRecordedAt: Date | null;
  presidentMembershipId: string | null;
  presidentName: string | null;
  treasurerMembershipId: string | null;
  treasurerName: string | null;
  /** Resolved from the roster when the officer is linked, for display. */
  presidentLabel: string | null;
  treasurerLabel: string | null;
  /** True when an officer is only a typed name. Surfaced to nudge account creation. */
  hasUnlinkedOfficer: boolean;
  notes: string | null;
  /** True for the term currently in force, derived from the dates. */
  isCurrent: boolean;
  createdAt: Date;
}
