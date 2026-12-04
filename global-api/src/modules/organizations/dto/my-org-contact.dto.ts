import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsEmail, IsOptional, IsString, Matches, MaxLength, ValidateIf } from "class-validator";
import { FRENCH_PHONE_RE } from "@common/spreadsheet/phone";

/**
 * What an A&C may change about its own organization record: how to reach it,
 * and nothing else.
 *
 * Both fields accept an explicit empty string so an address entered by mistake
 * can be cleared, which `@IsEmail` alone would refuse.
 */
export class UpdateMyOrgContactDto {
  @ApiPropertyOptional({
    description: "Where the BDE writes, including the charter deadline reminders.",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== "" && value !== null)
  @IsEmail({}, { message: "Adresse e-mail invalide." })
  @MaxLength(320)
  contactEmail?: string | null;

  @ApiPropertyOptional({ example: "06 12 34 56 78" })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  @ValidateIf((_, value) => value !== "" && value !== null)
  @Matches(FRENCH_PHONE_RE, { message: "Numéro de téléphone invalide." })
  contactPhone?: string | null;
}
