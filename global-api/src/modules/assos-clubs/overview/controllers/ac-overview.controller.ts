import { Controller, Get } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { AuthGroup, GrantLevel } from "@common/auth/types";
import { AcOverviewService } from "../services/ac-overview.service";
import type { AcOverviewDto } from "../dto/ac-overview.dto";

@ApiTags("assos-clubs")
@ApiBearerAuth()
@Controller("assos-clubs/overview")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class AcOverviewController {
  constructor(private readonly overview: AcOverviewService) {}

  @Get()
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({
    summary:
      "Cross-org overview of the associations & clubs: setup health, activity, money and " +
      "what awaits a BDE decision. BDI, or BDE staff with the assos-clubs grant.",
  })
  getOverview(): Promise<AcOverviewDto> {
    return this.overview.getOverview();
  }
}
