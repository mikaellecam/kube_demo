import { Controller, Get } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { type AuthenticatedUser } from "@common/auth/types";
import { PartnersService } from "../services/partners.service";
import { PartnerCategoriesService } from "../services/partner-categories.service";

/**
 * Student-facing partnerships, powering the mobile "Partenaires" screen.
 * Read-only: every published partner with its live offers, plus the active
 * category list (the filter chips).
 *
 * The caller matters here, unlike the other public content routes: a partner
 * flagged `cotisantsOnly` comes back with its promo codes blanked for anyone who
 * has not paid. See `PartnersService.codesUnlockedFor`.
 */
@ApiTags("partners")
@ApiBearerAuth()
@Controller("application/partners")
export class PartnersPublicController {
  constructor(
    private readonly partners: PartnersService,
    private readonly categories: PartnerCategoriesService,
  ) {}

  @Get()
  @AllowStudents()
  @ApiOperation({ summary: "List published partners for the mobile screen" })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.partners.listPublic(user);
  }

  @Get("categories")
  @AllowStudents()
  @ApiOperation({ summary: "List active partner categories (the filter chips)" })
  listCategories() {
    return this.categories.list();
  }
}
