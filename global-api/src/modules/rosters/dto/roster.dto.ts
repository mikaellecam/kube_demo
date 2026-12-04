import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, IsUUID, Matches } from "class-validator";

const MANDATE_RE = /^\d{4}-\d{4}$/;

/**
 * Roster members are link-only (V3.1 D1): the member MUST reference an
 * existing student row. Student records are created exclusively via the BDE
 * dashboard or the mobile app — never from a roster.
 */
export class CreateOrgMemberDto {
  @ApiProperty({ description: "Existing student id to link as a member" })
  @IsUUID()
  studentId!: string;

  @ApiProperty({ example: "2026-2027" })
  @IsString()
  @Matches(MANDATE_RE, { message: "L'année de mandat doit être au format AAAA-AAAA." })
  mandateYear!: string;

  @ApiPropertyOptional({ example: "président" })
  @IsOptional()
  @IsString()
  roleInOrg?: string;
}

/**
 * Only membership fields are editable from the roster. Student identity
 * (name, email, promotion, filière) is managed on the student record itself.
 */
export class UpdateOrgMemberDto {
  @ApiPropertyOptional({ example: "2026-2027" })
  @IsOptional()
  @IsString()
  @Matches(MANDATE_RE, { message: "L'année de mandat doit être au format AAAA-AAAA." })
  mandateYear?: string;

  @ApiPropertyOptional({ example: "président" })
  @IsOptional()
  @IsString()
  roleInOrg?: string;
}

export class RosterQueryDto {
  // Both carry the format check. Without it a typo rendered an empty roster with
  // no explanation at all, since the service simply matched nothing.
  @ApiPropertyOptional({ example: "2026-2027", description: "Filter to a single A&C mandate year" })
  @IsOptional()
  @IsString()
  @Matches(MANDATE_RE, { message: "L'année de mandat doit être au format AAAA-AAAA." })
  mandateYear?: string;

  @ApiPropertyOptional({
    example: "2026-2027",
    description: "BDE mandate year used for the cotisation status lookup",
  })
  @IsOptional()
  @IsString()
  @Matches(MANDATE_RE, { message: "L'année de mandat doit être au format AAAA-AAAA." })
  bdeMandateYear?: string;

  @ApiPropertyOptional({
    description: "BDI override — list a specific org. Ignored for A&C accounts.",
  })
  @IsOptional()
  @IsUUID()
  orgId?: string;
}

export class DuplicateMandateDto {
  @ApiProperty({ example: "2025-2026" })
  @IsString()
  @Matches(MANDATE_RE)
  fromMandate!: string;

  @ApiProperty({ example: "2026-2027" })
  @IsString()
  @Matches(MANDATE_RE)
  toMandate!: string;
}
