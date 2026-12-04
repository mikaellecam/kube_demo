import {
  IsDateString,
  MinLength,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { TYPED_PHONE_RE } from "@common/spreadsheet/phone";
import { FiliereProgramType } from "@modules/ecole/filieres/dto/filiere.dto";

/**
 * The years whose filière is mandatory at onboarding (GENERAL-153). 1A and 2A
 * are the cycle préparatoire and have none; 6A+ may leave it empty. Shared by
 * both onboarding DTOs, and mirrored by the mobile and dashboard forms.
 */
export const FILIERE_REQUIRED_PROMOTIONS: readonly string[] = ["3A", "4A", "5A"];

/** Validate the filière when the year demands one, or when one was sent anyway. */
export function filiereToValidate(o: { promotion?: string; filiereId?: string | null }): boolean {
  return FILIERE_REQUIRED_PROMOTIONS.includes(o.promotion ?? "") || o.filiereId != null;
}

export const PHONE_REQUIRED_MESSAGE = "Ton numéro de téléphone est obligatoire.";
export const PHONE_INVALID_MESSAGE = "Numéro de téléphone invalide.";

/**
 * Payload a logged-in student submits from the mobile onboarding "personal info"
 * step (POST /api/me/onboarding).
 *
 * Note: statut (FISE/FISA) is NOT sent — it is encoded by the chosen filière's
 * `programType`. The mobile select uses statut only to narrow the filière list
 * down to a single `filiereId`. firstName / lastName / schoolEmail already come
 * from Authentik (SessionGuard auto-claim), so they are not re-collected here.
 */
export class CompleteOnboardingDto {
  /**
   * Required for 3A to 5A only (`FILIERE_REQUIRED_PROMOTIONS`).
   *
   * 1A and 2A are the cycle préparatoire: there is no major yet, so requiring
   * one forced every first-year to assert something untrue about themselves.
   * 6A+ may leave it empty too. `students.filiere_id` is nullable, and
   * `UpdateMyProfileDto` treats it as optional.
   *
   * Deliberately NOT paired with a "1A/2A must not send one" check: older mobile
   * builds ask every year for a filière, and refusing their payload would break
   * onboarding for anyone who has not updated.
   */
  @ApiPropertyOptional({ description: "Filière id. Required for 3A, 4A and 5A only." })
  @ValidateIf(filiereToValidate)
  @IsUUID("all", { message: "Choisis ta filière." })
  filiereId?: string;

  @ApiProperty({ enum: ["1A", "2A", "3A", "4A", "5A", "6A+"] })
  @IsIn(["1A", "2A", "3A", "4A", "5A", "6A+"], {
    message: "promotion must be one of: 1A, 2A, 3A, 4A, 5A, 6A+",
  })
  promotion!: string;

  @ApiProperty({ description: "Date of birth, ISO date (YYYY-MM-DD)" })
  @IsDateString()
  birthDate!: string;

  /**
   * Mandatory since GENERAL-153. A paper cotisation sheet carries a name, a
   * promotion and a phone, and the phone is the only one of the three that can
   * confirm or contradict a match between a paper ghost and the account its
   * owner later creates.
   *
   * It was optional while 1.0.48 went through the stores, because the build
   * before it (runtime 1.1.0) never sends one and cannot be updated over the
   * air. Required again by GENERAL-160, once 1.0.48 was live on both stores and
   * the minimum runtime gate was set to 1.3.0, which walls that build off.
   */
  @ApiProperty({ description: "The student's phone number, French or international" })
  @IsString({ message: PHONE_REQUIRED_MESSAGE })
  @MaxLength(30)
  @Matches(TYPED_PHONE_RE, { message: PHONE_INVALID_MESSAGE })
  phone!: string;
}

/**
 * Query for the student-facing filière list (GET /api/me/onboarding/filieres).
 * `programType` corresponds to the FISE/FISA "statut" the student picked.
 */
export class OnboardingFilieresQueryDto {
  @ApiPropertyOptional({ enum: FiliereProgramType })
  @IsOptional()
  @IsEnum(FiliereProgramType)
  programType?: FiliereProgramType;
}

/**
 * Self-service personal-info edits from the mobile settings (PATCH /api/me/profile).
 * All fields optional (partial patch).
 *
 * firstName/lastName ARE editable, and only became safe to expose recently. They
 * used to be a MATCHING key: the resolver would attach an incoming login to any
 * unclaimed row with the same normalized name, so letting someone choose their
 * own name let them choose whose record they landed on. Both automatic paths now
 * pass `allowNameMatch: false`, which makes the name display data.
 *
 * `schoolEmail` stays read-only — it is the key that binds a person to their
 * Authentik account, and it must match what they sign in with.
 */
export class UpdateMyProfileDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  firstName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  lastName?: string;

  /**
   * Omitted leaves it alone, but it can never be cleared: an empty string fails
   * the pattern, and `updatePersonalInfo` ignores a null. Mandatory since
   * GENERAL-153.
   */
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  @Matches(TYPED_PHONE_RE, { message: PHONE_INVALID_MESSAGE })
  phone?: string;

  @ApiPropertyOptional({ description: "Date of birth, ISO date (YYYY-MM-DD)" })
  @IsOptional()
  @IsDateString()
  birthDate?: string;

  /**
   * `null` CLEARS it, which is different from omitting the key.
   *
   * A student moving back to 1A or 2A has no filière any more, and a partial
   * patch that only knows "absent means leave alone" would strand the major
   * they had before. `@IsOptional()` skips validation for null as well as
   * undefined, so null reaches the service and the service writes it.
   */
  @ApiPropertyOptional({ description: "Filière id, or null to clear it (1A/2A have none)." })
  @IsOptional()
  @IsUUID()
  filiereId?: string | null;

  @ApiPropertyOptional({ enum: ["1A", "2A", "3A", "4A", "5A", "6A+"] })
  @IsOptional()
  @IsIn(["1A", "2A", "3A", "4A", "5A", "6A+"], {
    message: "promotion must be one of: 1A, 2A, 3A, 4A, 5A, 6A+",
  })
  promotion?: string;

  @ApiPropertyOptional({ description: "Emergency contact phone" })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  emergencyContactPhone?: string;

  @ApiPropertyOptional({ description: "Who the emergency contact is" })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  emergencyContactRelation?: string;
}
