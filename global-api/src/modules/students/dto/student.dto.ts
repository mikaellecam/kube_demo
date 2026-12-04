import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  IsArray,
  IsBoolean,
  ArrayMinSize,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import { BooleanQuery } from "@common/dto/boolean-query";
import { PaginationQueryDto } from "@common/dto/pagination.dto";
import type { Student } from "../entities/student.schema";

/**
 * Match-confidence hint surfaced by the resolver. Useful for UI badges in the
 * disambiguation picker.
 */
export enum StudentMatchReason {
  USER_ID = "userId",
  SCHOOL_EMAIL = "schoolEmail",
  MATRICULE = "matricule",
  NAME = "name",
}

export enum StudentAmbiguityReason {
  /** Exactly one row shares this name. Still a human decision - see below. */
  NAME_MATCH_NEEDS_REVIEW = "NAME_MATCH_NEEDS_REVIEW",
  MULTIPLE_NAME_MATCH = "MULTIPLE_NAME_MATCH",
  DUPLICATE_GHOSTS = "DUPLICATE_GHOSTS",
  EMAIL_NAME_MISMATCH = "EMAIL_NAME_MISMATCH",
}

/**
 * Human-readable explanation for a 409 STUDENT_AMBIGUOUS, so the dashboard's
 * generic error toast says something the BDI can act on. Without it the
 * response carries only a machine code and the toast is a dead end.
 */
export function ambiguityMessage(
  reason: StudentAmbiguityReason,
  candidates: { firstName: string; lastName: string; schoolEmail: string | null }[],
): string {
  const who = candidates
    .map((c) => `${c.firstName} ${c.lastName}${c.schoolEmail ? ` (${c.schoolEmail})` : ""}`)
    .join(", ");
  switch (reason) {
    case StudentAmbiguityReason.NAME_MATCH_NEEDS_REVIEW:
      return `Une fiche porte déjà ce nom : ${who}. Vérifie s'il s'agit de la même personne — si oui, sélectionne-la au lieu d'en créer une nouvelle ; sinon, renseigne l'email INSA pour les distinguer.`;
    case StudentAmbiguityReason.MULTIPLE_NAME_MATCH:
      return `Plusieurs fiches portent ce nom : ${who}. Renseigne l'email INSA pour lever l'ambiguïté.`;
    case StudentAmbiguityReason.DUPLICATE_GHOSTS:
      return `Plusieurs fiches correspondent : ${who}. Elles doivent être fusionnées avant de continuer.`;
    case StudentAmbiguityReason.EMAIL_NAME_MISMATCH:
      return `L'email et le nom ne désignent pas la même fiche : ${who}.`;
  }
}

export class CreateStudentDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  firstName!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  lastName!: string;

  @ApiProperty({ description: "Must be an @insa-hdf.fr address" })
  @IsEmail()
  @Matches(/@insa-hdf\.fr$/i, { message: "L'email doit utiliser le domaine @insa-hdf.fr" })
  schoolEmail!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  phone!: string;

  @ApiProperty()
  @IsUUID()
  filiereId!: string;

  @ApiProperty({ enum: ["1A", "2A", "3A", "4A", "5A", "6A+"] })
  @IsIn(["1A", "2A", "3A", "4A", "5A", "6A+"], {
    message: "promotion must be one of: 1A, 2A, 3A, 4A, 5A, 6A+",
  })
  promotion!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  matricule?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;
}

/**
 * The two addresses that are NOT on `CreateStudentDto` live here, so they can
 * only ever be patched onto an existing fiche and never smuggled into the
 * create path (which routes its single address through `routeEmail`).
 *
 * Empty string clears; omitting the key leaves the column alone.
 */
export class UpdateStudentDto extends PartialType(CreateStudentDto) {
  @ApiPropertyOptional({
    description:
      "Personal (non-school) address. Contact only — matched on by nothing, " +
      "and NOT the address this person signs in with. Empty string clears it.",
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== "")
  @IsEmail()
  personalEmail?: string;

  @ApiPropertyOptional({
    description:
      "BDE address. Setting it marks the person a BDE member (member-card " +
      "scanner access). Empty string clears it, same as PATCH :id/unlink-bde.",
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== "")
  @IsEmail()
  bdeEmail?: string;
}

export class StudentQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: "Match firstName, lastName, or schoolEmail" })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  filiereId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  promotion?: string;

  @ApiPropertyOptional({ description: "If true, only show claimed students (userId is set)" })
  @IsOptional()
  @BooleanQuery()
  @IsBoolean()
  claimed?: boolean;
}

/**
 * Single-field typeahead query for the student combobox: matches school/BDE
 * email and (accent-insensitive) full name.
 *
 * Minimum 4 characters, not 2. The route is open to A&C service accounts for the
 * link-only roster add, and each call returns up to 8 full summaries — so a
 * 2-character floor made it a directory-scrape oracle: walking two- and
 * three-letter digrams reconstructs most of a 1500-student school. Four
 * characters means the caller has to substantially know who they are looking for,
 * which is what a typeahead for adding a known member actually needs.
 */
export class StudentSearchDto {
  @ApiProperty({ example: "jean.dupont@insa-hdf.fr", minLength: 4 })
  @IsString()
  @MinLength(4)
  @MaxLength(120)
  query!: string;
}

export class StudentMergeDto {
  @ApiProperty({ type: [String], description: "Student ids to merge into the URL :keepId" })
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID("4", { each: true })
  mergeIds!: string[];
}

export class StudentClaimDto {
  @ApiProperty({ description: "better-auth user.id to attach to this student" })
  @IsString()
  userId!: string;
}

/**
 * Public summary form returned alongside child entities (roster row,
 * cotisant row) and by POST /students/search (the picker). Avoids leaking
 * notes / matricule / phone / birthDate / userId.
 */
export interface StudentSummary {
  id: string;
  firstName: string;
  lastName: string;
  schoolEmail: string | null;
  /**
   * The non-school address, when there is one. Carried here so the picker can
   * still show SOMETHING for a first-year who signed up before their mailbox
   * existed and therefore has no school address at all.
   */
  personalEmail: string | null;
  bdeEmail: string | null;
  filiereId: string | null;
  promotion: string | null;
  isClaimed: boolean;
}

/**
 * `isClaimed` is passed in rather than derived from the row: "has a login" is a
 * property of `student_identities`, not a column on `students`. Queries feeding
 * this compute it with `hasLiveIdentitySql`.
 */
export function toStudentSummary(s: Student, isClaimed: boolean): StudentSummary {
  return {
    id: s.id,
    firstName: s.firstName,
    lastName: s.lastName,
    schoolEmail: s.schoolEmail,
    personalEmail: s.personalEmail,
    bdeEmail: s.bdeEmail,
    filiereId: s.filiereId,
    promotion: s.promotion,
    // Coerced: a caller that forgets the flag would otherwise serialise
    // `undefined` into a field the contract types as boolean, and the client's
    // "Fantôme / Lié" badge would silently read as unclaimed.
    isClaimed: Boolean(isClaimed),
  };
}

/**
 * "These two are not the same person."
 *
 * `keepId` is the CLAIMED record and `ghostId` the unclaimed one, in the same
 * order the merge takes them, so a reviewer cannot dismiss a pair one way and
 * see it come back the other.
 */
export class DismissDuplicateDto {
  @ApiProperty({ description: "The claimed record of the suggested pair." })
  @IsUUID()
  keepId!: string;

  @ApiProperty({ description: "The unclaimed ghost of the suggested pair." })
  @IsUUID()
  ghostId!: string;
}
