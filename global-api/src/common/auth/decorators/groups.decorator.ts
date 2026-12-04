import { SetMetadata } from "@nestjs/common";
import { AuthGroup } from "../types";

export const ALLOW_GROUPS_KEY = "allow_groups";

/**
 * Restrict a controller or handler to a set of Authentik groups.
 * BDI always passes regardless of the listed groups.
 *
 * Usage: @AllowGroups(AuthGroup.BDI)            — BDI only
 *        @AllowGroups(AuthGroup.AC_ACCOUNT)     — A&C accounts (and BDI)
 */
export const AllowGroups = (...groups: AuthGroup[]) => SetMetadata(ALLOW_GROUPS_KEY, groups);
