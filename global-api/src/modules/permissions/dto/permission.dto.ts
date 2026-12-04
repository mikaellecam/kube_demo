import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsBoolean, IsEnum, IsOptional, IsString, Matches } from "class-validator";
import { GrantLevel } from "@common/auth/types";

/**
 * The set of modules that can have grants. Mirrors the frontend MODULES const.
 * Stored as text in DB so adding a module doesn't require a migration.
 */
export const MODULES = [
  "treasury",
  "members",
  // NOTE: there is no `cotisations` key. It was declared for a plan where the
  // treasury team was granted the cotisant register; the register is now open to
  // BDI + BDE staff by group (anyone can be asked to hold the permanence stand),
  // so the grant would have had to be issued to essentially everyone and reissued
  // after every `POST /api/permissions/reset`. See cotisants.controller.ts.
  "communications",
  "events",
  "notifications",
  "bde",
  // Reference list of organizations only (GET /api/organizations), read by the
  // treasury relevé, the comms audience picker and the event owner picker. It
  // opens no page of its own, so it looks dead. It is not.
  "organizations",
  // Assos & Clubs: the BDE-side administration of clubs and associations. One
  // grant for the whole module, so the pôle A&C no longer needs the bdi group.
  "assos-clubs",
  "application",
  // Brand partnerships: the partner list, their offers and the category
  // taxonomy. Its own key rather than a slice of `application` so the pôle
  // partenariats gets these pages and nothing else of the app's content.
  "partenaires",
  // Campus map admin: places, buildings and place categories.
  "carte",
  // Standing access to the member-card scanner (reveals student PII: name, age,
  // cotisation, A&C list). Event-door scanning is authorized separately by event
  // scope — see member-card module. Keep in sync with the dashboard MODULES const.
  "member-card",
  // BDE inventory WRITE (GENERAL-117). Read needs no grant: any BDE member may
  // look. Checked from the PERSON by InventoryAccessService, not by GrantGuard,
  // because a member's phone holds a student login with no grants.
  "inventory",
] as const;

export type Module = (typeof MODULES)[number];
const MODULE_PATTERN = MODULES.join("|");

export class UpsertGrantDto {
  @ApiProperty({ description: "Authentik user id" })
  @IsString()
  userId!: string;

  @ApiProperty({ enum: MODULES })
  @IsString()
  @Matches(new RegExp(`^(${MODULE_PATTERN})$`), {
    message: `module must be one of: ${MODULES.join(", ")}`,
  })
  module!: Module;

  @ApiProperty({ enum: GrantLevel })
  @IsEnum(GrantLevel)
  level!: GrantLevel;
}

/**
 * "Accès complet (bureau)". Not a module and deliberately not a grant level:
 * the tier sits above the module matrix, so folding it in would have made
 * read/write mean two things. See AccountFlagsService for who may hold it.
 */
export class SetFullAccessDto {
  @ApiProperty({ description: "Authentik user id" })
  @IsString()
  userId!: string;

  @ApiProperty({ description: "true grants the tier, false revokes it" })
  @IsBoolean()
  enabled!: boolean;
}

export class GrantQueryDto {
  @ApiPropertyOptional({ description: "Filter to a single user" })
  @IsOptional()
  @IsString()
  userId?: string;
}
