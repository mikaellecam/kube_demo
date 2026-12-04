import { Controller, Get } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { CotisationRenewalService } from "../services/cotisation-renewal.service";

/**
 * Student-facing "Renouvelle ta cotisation" page content — free-text instructions
 * + an optional online-payment CTA. Read-only.
 */
@ApiTags("cotisants")
@ApiBearerAuth()
@Controller("cotisation")
export class CotisationRenewalPublicController {
  constructor(private readonly service: CotisationRenewalService) {}

  @Get("renewal")
  @AllowStudents()
  @ApiOperation({ summary: "Get the cotisation-renewal page content" })
  get() {
    return this.service.get();
  }
}
