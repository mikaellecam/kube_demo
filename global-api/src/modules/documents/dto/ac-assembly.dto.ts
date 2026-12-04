import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";

/**
 * AGO / AGE / AGM are the statutory assemblies, CA the conseil d'administration,
 * BUREAU and POLE the ordinary working meetings. Kept in sync with
 * `acAssemblyKindEnum`; a new kind is one enum value plus one migration.
 */
export const ASSEMBLY_KINDS = ["AGO", "AGE", "AGM", "CA", "BUREAU", "POLE", "AUTRE"] as const;
export type AssemblyKind = (typeof ASSEMBLY_KINDS)[number];

/** `HH:MM` or `HH:MM:SS`, which is what an <input type="time"> sends. */
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

export class AcAssemblyQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  orgId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  mandateId?: string;

  @ApiPropertyOptional({ enum: ASSEMBLY_KINDS })
  @IsOptional()
  @IsIn(ASSEMBLY_KINDS)
  kind?: AssemblyKind;
}

export class CreateAcAssemblyDto {
  @ApiProperty({ enum: ASSEMBLY_KINDS })
  @IsIn(ASSEMBLY_KINDS)
  kind!: AssemblyKind;

  @ApiProperty({ example: "2027-03-12" })
  @IsISO8601()
  heldOn!: string;

  @ApiPropertyOptional({ example: "18:30" })
  @IsOptional()
  @Matches(TIME_RE, { message: "Heure de début invalide, attendu HH:MM." })
  startTime?: string;

  @ApiPropertyOptional({ example: "20:00" })
  @IsOptional()
  @Matches(TIME_RE, { message: "Heure de fin invalide, attendu HH:MM." })
  endTime?: string;

  @ApiPropertyOptional({ example: "Amphi A" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  location?: string;

  @ApiPropertyOptional({ description: "Required for a POLE meeting, refused otherwise." })
  @IsOptional()
  @IsUUID()
  poleId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ description: "Defaults to the term covering heldOn." })
  @IsOptional()
  @IsUUID()
  mandateId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @ApiPropertyOptional({ description: "Defaults to the org's rule for this kind." })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  quorumNumerator?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  quorumDenominator?: number;
}

export class UpdateAcAssemblyDto {
  @ApiPropertyOptional({ enum: ASSEMBLY_KINDS })
  @IsOptional()
  @IsIn(ASSEMBLY_KINDS)
  kind?: AssemblyKind;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  heldOn?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Matches(TIME_RE, { message: "Heure de début invalide, attendu HH:MM." })
  startTime?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Matches(TIME_RE, { message: "Heure de fin invalide, attendu HH:MM." })
  endTime?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  location?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsUUID()
  poleId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsUUID()
  mandateId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  quorumNumerator?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  quorumDenominator?: number | null;
}

export interface AcAssemblyDto {
  id: string;
  orgId: string;
  kind: AssemblyKind;
  heldOn: string;
  startTime: string | null;
  endTime: string | null;
  location: string | null;
  poleId: string | null;
  poleName: string | null;
  title: string | null;
  mandateId: string | null;
  mandateYear: string | null;
  notes: string | null;
  quorumNumerator: number | null;
  quorumDenominator: number | null;
  documentCount: number;
  createdAt: Date;
}

/**
 * A meeting as one of its members sees it in the mobile EDT. No notes, no
 * quorum, no mandate: the app only places it on the agenda.
 */
export interface MyMeetingDto {
  id: string;
  orgId: string;
  orgName: string;
  orgType: string;
  kind: AssemblyKind;
  poleName: string | null;
  title: string | null;
  heldOn: string;
  startTime: string | null;
  endTime: string | null;
  location: string | null;
}
