import { Body, Controller, Get, Patch } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { BdeInfoService } from "../services/bde-info.service";
import { UpsertBdeInfoDto } from "../dto/bde-info.dto";

@ApiTags("bde-info")
@ApiBearerAuth()
@Controller("bde-info")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.AC_ACCOUNT)
export class BdeInfoController {
  constructor(private readonly bdeInfo: BdeInfoService) {}

  @Get()
  @ApiOperation({ summary: "BDE legal info used as PDF header" })
  get() {
    return this.bdeInfo.get();
  }

  @Patch()
  @AllowGroups(AuthGroup.BDI)
  // `BdeInfoResponse` keys the org as `organizationId`, not `id`, so the
  // response probe found nothing and this write went unrecorded. It is a
  // singleton (the UMBRELLA org's legal identity, used on every generated PDF).
  @Audit({ entityType: "bde_info", singleton: true })
  upsert(@Body() dto: UpsertBdeInfoDto, @CurrentUser() user: AuthenticatedUser) {
    return this.bdeInfo.upsert(dto, user);
  }
}
