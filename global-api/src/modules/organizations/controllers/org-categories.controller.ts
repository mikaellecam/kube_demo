import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import {
  AuthGroup,
  effectiveOrgId,
  hasFullAccess,
  type AuthenticatedUser,
} from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { OrgCategoriesService } from "../services/org-categories.service";
import { SetOrgCategoriesDto } from "../dto/ac-category.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * Which org a categories request targets: an AC_ACCOUNT is hard-scoped to its
 * own org; BDI may target any org via the :id path. A BDI impersonating an A&C
 * is resolved AS that A&C (group AC_ACCOUNT), so they edit that org's categories
 * directly. Mirrors `resolveAuthoringOrg` in fiche.controller.ts.
 */
function resolveOrg(user: AuthenticatedUser, requestedOrgId: string): string {
  const effective = effectiveOrgId(user);
  // The bureau full-access tier takes this branch too: it is BDE_STAFF with no
  // bound org, so `effective` is null and it must name the org with ?orgId=,
  // exactly like a non-impersonating BDI. Kept AHEAD of the AC_ACCOUNT branch so
  // an impersonated A&C still falls through to its own hard scoping.
  if (hasFullAccess(user)) {
    return effective ?? requestedOrgId;
  }
  if (user.group === AuthGroup.AC_ACCOUNT) {
    if (!effective) {
      throw new ForbiddenException("Votre compte de service n'a pas d'organisation associée");
    }
    if (requestedOrgId !== effective) {
      throw new ForbiddenException("Un compte A&C ne peut gérer que sa propre organisation");
    }
    return effective;
  }
  throw new ForbiddenException("Réservé aux comptes BDI et A&C");
}

/**
 * An A&C's themes (categories) — own-org scoped; BDI may target any org via the
 * :id path. GET returns the current set; PUT replaces it (≤3). The list of
 * assignable themes comes from GET /api/ac-categories. Immediate, not moderated.
 */
@ApiTags("organizations")
@ApiBearerAuth()
@Controller("organizations/:id/categories")
@AllowGroups(AuthGroup.BDI, AuthGroup.AC_ACCOUNT)
@AcModule("organisation")
export class OrgCategoriesController {
  constructor(private readonly orgCategories: OrgCategoriesService) {}

  @Get()
  @ApiOperation({ summary: "List an organization's assigned themes" })
  list(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.orgCategories.getForOrg(resolveOrg(user, id));
  }

  @Put()
  @Audit({ entityType: "org_category", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Replace an organization's themes (max 3)" })
  set(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: SetOrgCategoriesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orgCategories.setForOrg(resolveOrg(user, id), dto.categoryIds);
  }
}
