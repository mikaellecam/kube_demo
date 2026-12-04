import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";
import type { StudentSummary } from "@modules/students/dto/student.dto";

export const MANDATE_RE = /^\d{4}-\d{4}$/;

export type AcRoleScope = "BUREAU" | "POLE";
export type AcOfficerKind = "PRESIDENT" | "TREASURER";

// ───────────────────────────────────────────────────────────
// Read shapes
// ───────────────────────────────────────────────────────────

export interface AcRoleDto {
  id: string;
  name: string;
  scope: AcRoleScope;
  sortOrder: number;
  /** Non-null on the two roles ac_mandates stores as columns. Not editable. */
  officerKind: AcOfficerKind | null;
  /**
   * Sits on the conseil d'administration.
   *
   * Read-only for clients: it is decided by the RULE, not by a preference. Every
   * bureau rôle is on the CA and so is the pôle Responsable, which is what the
   * service stamps at creation. It stays a column rather than a name match so an
   * org that renames "Responsable" to "Chef de pôle" keeps its CA.
   */
  inCa: boolean;
  /** True for a role kept visible only because a past mandate still holds it. */
  archived: boolean;
  /** Live holders in the mandate being looked at. Drives the delete guard copy. */
  holders?: number;
}

export interface AcPoleDto {
  id: string;
  name: string;
  slug: string;
  sortOrder: number;
  archived: boolean;
  holders?: number;
}

export interface AcStructureDto {
  roles: AcRoleDto[];
  poles: AcPoleDto[];
}

export interface AcAssignmentDto {
  id: string;
  roleId: string;
  poleId: string | null;
}

export interface AcChartMemberDto {
  membershipId: string;
  student: StudentSummary;
  /**
   * What is left of the old free-text `role_in_org` once the structured roles
   * exist: a note, not a role. Rendered as a hidden-by-default column.
   */
  note: string | null;
  assignments: AcAssignmentDto[];
}

export interface AcChartDto {
  mandateYear: string;
  isCurrentMandate: boolean;
  /**
   * The catalogue, INCLUDING roles nobody holds and pôles nobody is in.
   *
   * The chart draws an empty slot for the two MANDATORY posts only, but it needs
   * the rest for three other things: the "ajouter un membre" dialog offers every
   * role, an archived role a past mandate still holds has to resolve to a name,
   * and the CA highlight reads `inCa` off the catalogue.
   */
  roles: AcRoleDto[];
  poles: AcPoleDto[];
  members: AcChartMemberDto[];
}

export interface AcAlumnusDto {
  id: string;
  student: StudentSummary;
  since: string;
  lastMandateYear: string | null;
  note: string | null;
}

export interface AcMandateYearOptionDto {
  mandateYear: string;
  /** There is an ac_mandates row for it, not just roster rows. */
  hasMandate: boolean;
  isCurrent: boolean;
}

// ───────────────────────────────────────────────────────────
// Write shapes
// ───────────────────────────────────────────────────────────

export class CreateAcRoleDto {
  @ApiProperty({ example: "Responsable communication" })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @ApiProperty({ enum: ["BUREAU", "POLE"] })
  @IsIn(["BUREAU", "POLE"])
  scope!: AcRoleScope;
}

export class UpdateAcRoleDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;
}

export class CreateAcPoleDto {
  @ApiProperty({ example: "Pôle Événements" })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;
}

export class UpdateAcPoleDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;
}

export class ReorderDto {
  @ApiProperty({ type: [String], description: "Every id of the group, in the wanted order" })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @IsUUID("4", { each: true })
  ids!: string[];
}

export class AssignRoleDto {
  @ApiProperty()
  @IsUUID()
  roleId!: string;

  @ApiPropertyOptional({ description: "Required for a POLE-scope role, refused for a BUREAU one" })
  @IsOptional()
  @IsUUID()
  poleId?: string;
}

export class ChartQueryDto {
  /**
   * Declared even though the controller reads it through its own
   * `@Query("orgId")`: the global pipe runs `forbidNonWhitelisted`, so a param
   * this DTO does not list is a 400 for the whole request. Binding a whole-DTO
   * query AND a raw param on the same handler is unique to `chart`, and this is
   * what made every `?orgId=` chart read fail for BDE staff.
   */
  @ApiPropertyOptional({ description: "Target org. Required for BDE staff, ignored for an A&C." })
  @IsOptional()
  @IsUUID()
  orgId?: string;

  @ApiPropertyOptional({ example: "2026-2027" })
  @IsOptional()
  @IsString()
  @Matches(MANDATE_RE, { message: "L'année de mandat doit être au format AAAA-AAAA." })
  mandateYear?: string;
}

export class RecordAlumnusDto {
  @ApiProperty({ description: "The roster row of the person leaving" })
  @IsUUID()
  membershipId!: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class BureauSeatDto {
  @ApiProperty()
  @IsUUID()
  roleId!: string;

  @ApiPropertyOptional({ description: "The OUTGOING roster row of the person taking the seat" })
  @IsOptional()
  @IsUUID()
  membershipId?: string;

  @ApiPropertyOptional({ description: "A typed name, for an officer with no account yet" })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;
}

export class RunPassationDto {
  /**
   * The mandate the client BUILT this selection from, checked against the one
   * the batch is actually open on.
   *
   * The roster page has a year selector, and the dialog lists whichever year is
   * on screen. Browsing an older year and launching the handover sent that
   * year's membership ids: they matched nothing in the real outgoing roster, so
   * every leaver silently stayed, and the run is one-shot.
   */
  @ApiProperty({ example: "2026-2027", description: "The mandate the effectif moves out of" })
  @IsString()
  @Matches(MANDATE_RE, { message: "L'année de mandat doit être au format AAAA-AAAA." })
  fromMandateYear!: string;

  @ApiProperty({ example: "2027-2028", description: "The mandate the effectif moves into" })
  @IsString()
  @Matches(MANDATE_RE, { message: "L'année de mandat doit être au format AAAA-AAAA." })
  toMandateYear!: string;

  @ApiProperty({ type: [String], description: "Roster rows of the people leaving" })
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID("4", { each: true })
  leavingMembershipIds!: string[];

  @ApiProperty({
    type: [BureauSeatDto],
    description: "Who takes which bureau seat in the new mandate. Bureau roles never carry.",
  })
  @IsArray()
  @ArrayMaxSize(50)
  // Without BOTH of these the global ValidationPipe never descends into the
  // seats, so a non-uuid roleId reaches `requireRole`'s uuid-typed query and
  // comes back as a Postgres 22P02, i.e. a 500 instead of a field error.
  @ValidateNested({ each: true })
  @Type(() => BureauSeatDto)
  bureau!: BureauSeatDto[];
}

export interface PassationStateDto {
  /** The batch can be run right now. */
  available: boolean;
  /** Why not, in French, when it cannot. */
  reason: string | null;
  fromMandateYear: string | null;
  toMandateYear: string | null;
  passationDate: string | null;
  alreadyCarriedAt: Date | null;
}
