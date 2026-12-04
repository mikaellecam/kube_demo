import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, IsUUID, Matches } from "class-validator";

const MANDATE_RE = /^\d{4}-\d{4}$/;

/**
 * Query for the BDE-side roster admin.
 *
 * `orgId` is REQUIRED, and that is the whole point of this DTO existing
 * separately from `RosterQueryDto`. A BDE staffer has no org of their own, so
 * there is no sensible default to fall back on: an optional `orgId` would mean
 * either "every club's members at once" or a silent no-op, and both are wrong.
 * Making it required moves the rule into the global ValidationPipe, so no
 * handler in this controller can reach the service without an explicit org.
 */
export class AcRosterAdminQueryDto {
  @ApiProperty({ description: "The organization to act on. Required, never implicit." })
  @IsUUID()
  orgId!: string;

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
}

/** Body-less variant for the mutation routes, which only need the org. */
export class AcRosterOrgQueryDto {
  @ApiProperty({ description: "The organization to act on. Required, never implicit." })
  @IsUUID()
  orgId!: string;
}
