import { SetMetadata } from "@nestjs/common";
import { GrantLevel } from "../types";

export const REQUIRE_GRANT_KEY = "require_grant";

export interface GrantRequirement {
  /** One module, or several — holding ANY of them at `level` satisfies the route. */
  module: string | string[];
  level: GrantLevel;
}

/**
 * Require a specific module + level grant on the authenticated user.
 * BDI bypasses this check (BDI has implicit access to everything).
 *
 * Usage: @RequireGrant("treasury", GrantLevel.WRITE)
 *
 * An array means "any of these", for a route two modules legitimately share.
 * `GET /api/organizations` is the case that introduced it: it is reference data
 * read both by the treasury reports and by the Assos & Clubs module, and neither
 * grant should have to imply the other.
 *
 * Usage: @RequireGrant(["organizations", "assos-clubs"], GrantLevel.READ)
 *
 * Keep using this decorator rather than adding a second one for the any-of case:
 * `grant-coverage.spec.ts` scans controller source for `@RequireGrant(`, so a
 * differently-named decorator would silently drop its routes out of the
 * A&C-reachability inventory.
 */
export const RequireGrant = (module: string | string[], level: GrantLevel = GrantLevel.READ) =>
  SetMetadata(REQUIRE_GRANT_KEY, { module, level } satisfies GrantRequirement);
