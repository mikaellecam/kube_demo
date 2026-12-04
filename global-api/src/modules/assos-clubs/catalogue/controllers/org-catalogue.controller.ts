import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import {
  BulkCreateOrganizationsDto,
  CreateOrganizationDto,
  OrganizationQueryDto,
  UpdateOrganizationDto,
} from "@modules/organizations/dto/organization.dto";

/**
 * The org catalogue and its lifecycle, BDE side. Creating and archiving a club
 * stops being BDI-only and becomes assos-clubs WRITE: setting up a new club is
 * the pôle's job, and making them ask a BDI for it was the problem this module
 * exists to solve. BDI still passes everywhere by bypass.
 *
 * The A&C's own read of its org stayed behind in
 * `modules/organizations/controllers/my-org.controller.ts`. That split is what
 * keeps `@Get(":id")` free of a `@RequireGrant` and therefore out of the
 * reachability inventory in grant-coverage.spec.ts.
 *
 * `GET /` takes both grants because the org list is reference data: the treasury
 * relevé, the comms audience picker and the event owner picker all read it, and
 * neither grant should have to imply the other.
 */
@ApiTags("organizations")
@ApiBearerAuth()
@Controller("organizations")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class OrgCatalogueController {
  constructor(private readonly orgs: OrganizationsService) {}

  @Get()
  @RequireGrant(["organizations", "assos-clubs"], GrantLevel.READ)
  @ApiOperation({ summary: "List organizations (the organizations or assos-clubs grant)" })
  list(@Query() query: OrganizationQueryDto) {
    return this.orgs.list(query);
  }

  @Post()
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "organization" })
  @ApiOperation({ summary: "Create an organization" })
  create(@Body() dto: CreateOrganizationDto, @CurrentUser() user: AuthenticatedUser) {
    return this.orgs.create(dto, user.sub);
  }

  @Post("bulk")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  // Organizations are the root of the tenancy model — every spending entity,
  // roster, fiche and A&C service-account binding hangs off an org id — and this
  // accepts up to 500 in one transaction. `singleton` because the response is
  // `{ created: [...] }` with no top-level id; the request body is recorded in
  // `changes`.
  @Audit({ entityType: "organization", action: "CREATE", singleton: true })
  @ApiOperation({ summary: "Bulk-create organizations (all-or-nothing transaction)" })
  bulkCreate(@Body() dto: BulkCreateOrganizationsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.orgs.bulkCreate(dto, user.sub);
  }

  @Patch(":id")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "organization", idFrom: "param" })
  @ApiOperation({ summary: "Update an organization" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateOrganizationDto) {
    return this.orgs.update(id, dto);
  }

  @Delete(":id")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "organization", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Archive (soft-delete) an organization" })
  async archive(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.orgs.archive(id, user.sub);
  }

  @Post(":id/restore")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "organization", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Restore a previously archived organization" })
  restore(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.orgs.restore(id, user.sub);
  }

  // Deliberately NOT delegated. The service already refuses when NDFs,
  // transactions or budgets reference the org, but this is the one irreversible
  // action in the module and a WRITE grant should not also be a hard-delete
  // grant. The route-level @AllowGroups overrides the class-level one entirely.
  @Delete(":id/permanent")
  @AllowGroups(AuthGroup.BDI)
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "organization", action: "DELETE", idFrom: "param" })
  @ApiOperation({
    summary:
      "Hard-delete an archived organization (BDI only). Refuses if NDFs/transactions/budgets " +
      "reference it.",
  })
  async permanentDelete(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.orgs.permanentDelete(id, user.sub);
  }
}
