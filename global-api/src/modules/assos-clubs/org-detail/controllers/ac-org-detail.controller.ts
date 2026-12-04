import { Body, Controller, Get, Param, ParseUUIDPipe, Put, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { AuthGroup, GrantLevel } from "@common/auth/types";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { Audit } from "@common/audit/audit.decorator";
import type { AuthenticatedUser } from "@common/auth/types";
import { OrgCategoriesService } from "@modules/organizations/services/org-categories.service";
import { SetOrgCategoriesDto } from "@modules/organizations/dto/ac-category.dto";
import { EventsService } from "@modules/events/services/events.service";
import { FeedService } from "@modules/application/feed/services/feed.service";
import { EventQueryDto } from "@modules/events/dto/event.dto";
import { FeedQueryDto } from "@modules/application/feed/dto/feed-post.dto";
import { AcOrgDetailService } from "../services/ac-org-detail.service";
import type { AcOrgDetailDto } from "../dto/ac-org-detail.dto";

@ApiTags("assos-clubs")
@ApiBearerAuth()
@Controller("assos-clubs/orgs")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class AcOrgDetailController {
  constructor(
    private readonly detail: AcOrgDetailService,
    private readonly orgCategories: OrgCategoriesService,
    private readonly events: EventsService,
    private readonly feed: FeedService,
  ) {}

  @Get(":orgId")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({
    summary:
      "One association or club: identity, themes, service accounts, fiche state, map pin and " +
      "finances for the current mandate. Replaces GET /organizations/:id/profile.",
  })
  getDetail(@Param("orgId", ParseUUIDPipe) orgId: string): Promise<AcOrgDetailDto> {
    return this.detail.getDetail(orgId);
  }

  @Get(":orgId/categories")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "The themes this club is filed under" })
  categories(@Param("orgId", ParseUUIDPipe) orgId: string) {
    return this.orgCategories.getForOrg(orgId);
  }

  @Put(":orgId/categories")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "org_category", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Set this club's themes, on its behalf (max 3)" })
  setCategories(@Param("orgId", ParseUUIDPipe) orgId: string, @Body() dto: SetOrgCategoriesDto) {
    return this.orgCategories.setForOrg(orgId, dto.categoryIds);
  }

  @Get(":orgId/events")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({
    summary:
      "This club's events. Read-only: moderating one is the Événements section, " +
      "under the events grant, and this deep-links there.",
  })
  events_(
    @Param("orgId", ParseUUIDPipe) orgId: string,
    @Query() query: EventQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // The org is forced from the path, so a client cannot widen the scope by
    // passing its own ownerOrgId.
    return this.events.listMine({ ...query, ownerOrgId: orgId }, user);
  }

  @Get(":orgId/posts")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({
    summary:
      "This club's feed posts. Read-only, same reasoning as the events tab: " +
      "validation lives in Actualités under the application grant.",
  })
  posts(
    @Param("orgId", ParseUUIDPipe) orgId: string,
    @Query() query: FeedQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.feed.listMine({ ...query, authorOrgId: orgId }, user);
  }
}
