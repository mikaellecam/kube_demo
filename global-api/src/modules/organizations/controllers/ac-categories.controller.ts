import { Controller, Get, Param, ParseUUIDPipe, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AuthGroup } from "@common/auth/types";
import { AcCategoriesService } from "../services/ac-categories.service";
import { CategoryListQueryDto } from "../dto/ac-category.dto";

/**
 * Master list of A&C themes, read side.
 *
 * Reads are open to staff and to A&C accounts because a club's own theme picker
 * on /mon-organisation consumes this list. They carry no `@RequireGrant`, and
 * must not grow one: an A&C bypasses the GrantGuard, so a grant here would gate
 * nothing for them while pushing these routes into the reachability inventory in
 * `grant-coverage.spec.ts` and blunting that tripwire.
 *
 * The writes live at `assos-clubs/categories` on the assos-clubs grant.
 * Curating the catalogue every club picks from is BDE work; picking from it is
 * the club's, and that lives in `org-categories.controller.ts`.
 */
@ApiTags("ac-categories")
@ApiBearerAuth()
@Controller("ac-categories")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.AC_ACCOUNT)
export class AcCategoriesController {
  constructor(private readonly categories: AcCategoriesService) {}

  @Get()
  @ApiOperation({ summary: "List A&C categories (themes)" })
  list(@Query() query: CategoryListQueryDto) {
    return this.categories.list(query.status);
  }

  @Get(":id")
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.categories.findById(id);
  }
}
