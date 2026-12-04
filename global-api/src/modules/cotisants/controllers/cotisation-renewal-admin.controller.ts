import { Body, Controller, Put } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { CotisationRenewalService } from "../services/cotisation-renewal.service";
import { UpdateCotisationRenewalDto } from "../dto/cotisation-renewal.dto";

/**
 * BDE authoring of the "Renouvelle ta cotisation" page (BDI, like the rest of
 * cotisation management). Upserts the singleton content.
 */
@ApiTags("cotisants")
@ApiBearerAuth()
@Controller("cotisation")
@AllowGroups(AuthGroup.BDI)
export class CotisationRenewalAdminController {
  constructor(private readonly service: CotisationRenewalService) {}

  @Put("renewal")
  @Audit({ entityType: "cotisation_renewal", action: "UPDATE", singleton: true })
  @ApiOperation({ summary: "Update the cotisation-renewal page content" })
  update(@Body() dto: UpdateCotisationRenewalDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.update(dto, user.sub);
  }
}
