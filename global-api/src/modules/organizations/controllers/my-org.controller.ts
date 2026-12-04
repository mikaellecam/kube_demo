import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import { Audit } from "@common/audit/audit.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { OrganizationsService } from "../services/organizations.service";
import { UpdateMyOrgContactDto } from "../dto/my-org-contact.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * An A&C service account reading its own organization. This is what powers
 * /mon-organisation, and it is the whole of what a club may see here.
 *
 * It carries NO `@RequireGrant`, and must not grow one. An A&C account holds no
 * grants and bypasses GrantGuard, so a grant here would gate nothing for them
 * while putting the route into the reachability inventory in
 * grant-coverage.spec.ts and blunting that tripwire. The BDE-side catalogue,
 * with its grants, is `modules/assos-clubs/catalogue`.
 *
 * Naming follows the other self-service controllers: my-org-treasury,
 * my-org-treasury-requests, my-place.
 */
@ApiTags("organizations")
@ApiBearerAuth()
@Controller("organizations")
@AllowGroups(AuthGroup.BDI, AuthGroup.AC_ACCOUNT)
@AcModule("organisation")
export class MyOrgController {
  constructor(private readonly orgs: OrganizationsService) {}

  @Get(":id")
  @ApiOperation({ summary: "Get one organization by id (A&C accounts: own org only)" })
  findOne(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    this.assertOwn(id, user);
    return this.orgs.findById(id);
  }

  /**
   * The two fields that decide whether an organization can be REACHED.
   *
   * Exempt from the charter write block on purpose. `contactEmail` is where the
   * charter reminders are sent, so an association with a stale address is warned
   * into a void and then blocked; leaving it unable to fix that while blocked
   * would make the silence self-sustaining.
   *
   * Backed by `updateOwnContact`, not the general `update`, which can rename an
   * organization, change its type and archive it. A narrow method cannot do any
   * of that however the DTOs evolve.
   */
  @Patch(":id/contact")
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "organization", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Update this organization's own contact details" })
  updateContact(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateMyOrgContactDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    this.assertOwn(id, user);
    return this.orgs.updateOwnContact(id, dto);
  }

  private assertOwn(id: string, user: AuthenticatedUser): void {
    if (user.group === AuthGroup.AC_ACCOUNT && user.orgId !== id) {
      throw new ForbiddenException("A&C accounts can only access their own organization");
    }
  }
}
