import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Put,
  Query,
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
import { PlacesService } from "../services/places.service";
import { UpsertMyPlaceDto } from "../dto/place.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * Which org a my-place request targets: an AC_ACCOUNT is hard-scoped to its own
 * org; a non-impersonating BDI may target any org via ?orgId=. A BDI impersonating
 * an A&C is resolved AS that A&C and edits that org's pin directly. Mirrors
 * `resolveAuthoringOrg` in fiche.controller.ts.
 */
function resolveOrg(user: AuthenticatedUser, requestedOrgId?: string): string {
  const effective = effectiveOrgId(user);
  // The bureau full-access tier takes this branch too: it is BDE_STAFF with no
  // bound org, so `effective` is null and it must name the org with ?orgId=,
  // exactly like a non-impersonating BDI. Kept AHEAD of the AC_ACCOUNT branch so
  // an impersonated A&C still falls through to its own hard scoping.
  if (hasFullAccess(user)) {
    if (effective) return effective;
    if (!requestedOrgId) throw new BadRequestException("BDI doit préciser ?orgId=…");
    return requestedOrgId;
  }
  if (user.group === AuthGroup.AC_ACCOUNT) {
    if (!effective) {
      throw new ForbiddenException("Votre compte de service n'a pas d'organisation associée");
    }
    if (requestedOrgId && requestedOrgId !== effective) {
      throw new ForbiddenException("Un compte A&C ne peut gérer que sa propre organisation");
    }
    return effective;
  }
  throw new ForbiddenException("Réservé aux comptes BDI et A&C");
}

/**
 * An A&C's own location on the campus map — own-org scoped; BDI may target any
 * org via ?orgId=. GET returns the current pin; PUT creates/moves it. Immediate,
 * NOT moderated (like the A&C themes). The card's name/logo/description are
 * resolved from the org's fiche, so only the pin (+ room code) is set here.
 */
@ApiTags("carte")
@ApiBearerAuth()
@Controller("carte")
@AllowGroups(AuthGroup.BDI, AuthGroup.AC_ACCOUNT)
@AcModule("organisation")
export class MyPlaceController {
  constructor(private readonly places: PlacesService) {}

  @Get("my-place")
  @ApiOperation({ summary: "Get my A&C's current map pin (or null)" })
  get(@Query("orgId") orgId: string | undefined, @CurrentUser() user: AuthenticatedUser) {
    return this.places.getMyAcPlace(resolveOrg(user, orgId));
  }

  @Put("my-place")
  @Audit({ entityType: "place" })
  @ApiOperation({ summary: "Create or move my A&C's map pin (immediate)" })
  upsert(
    @Query("orgId") orgId: string | undefined,
    @Body() dto: UpsertMyPlaceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.places.upsertMyAcPlace(resolveOrg(user, orgId), dto);
  }
}
