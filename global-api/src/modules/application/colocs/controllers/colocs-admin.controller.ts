import {
  Body,
  Controller,
  Delete,
  Get,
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
import { ColocsService } from "../services/colocs.service";
import { ColocOffersService } from "../services/coloc-offers.service";
import {
  ApproveColocRevisionDto,
  ColocRevisionQueryDto,
  RejectColocRevisionDto,
  UpdateColocAdminDto,
  UpdateColocOfferAdminDto,
} from "../dto/coloc.dto";

/**
 * The BDE side of colocs (GENERAL-140): the validation queue every student
 * request goes through, and direct moderation of live colocs. Under the
 * `application` grant like the rest of app content moderation.
 *
 * The class-level @AllowGroups is load-bearing: GroupsGuard fails open, and an
 * A&C service account bypasses GrantGuard, so without it a club could read
 * every requester's name and emails and approve its own content.
 */
@ApiTags("application")
@ApiBearerAuth()
@Controller("application/colocs-admin")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class ColocsAdminController {
  constructor(
    private readonly colocs: ColocsService,
    private readonly offers: ColocOffersService,
  ) {}

  @Get()
  @RequireGrant("application", GrantLevel.READ)
  @ApiOperation({ summary: "Every live coloc, hidden ones included, with its owner" })
  list() {
    return this.colocs.listAdmin();
  }

  @Get("revisions")
  @RequireGrant("application", GrantLevel.READ)
  @ApiOperation({ summary: "The validation queue, with likely duplicates per request" })
  listRevisions(@Query() query: ColocRevisionQueryDto) {
    return this.colocs.listRevisions(query.status);
  }

  @Post("revisions/:id/approve")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "coloc_revision", idFrom: "param" })
  @ApiOperation({ summary: "Approve a request, optionally corrected; it goes live" })
  approve(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: ApproveColocRevisionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.colocs.approve(id, user.sub, dto.content);
  }

  @Post("revisions/:id/reject")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "coloc_revision", idFrom: "param" })
  @ApiOperation({ summary: "Refuse a request with a reason shown to the student" })
  reject(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: RejectColocRevisionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.colocs.reject(id, user.sub, dto.reason);
  }

  @Patch(":id")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "coloc", idFrom: "param" })
  @ApiOperation({ summary: "Edit or hide a live coloc, immediately" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateColocAdminDto) {
    return this.colocs.updateAdmin(id, dto);
  }

  @Patch(":id/offer")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "coloc_offer", idFrom: "param" })
  @ApiOperation({ summary: "Edit a coloc's open offer, immediately" })
  async updateOffer(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateColocOfferAdminDto) {
    await this.colocs.requireLiveColoc(id);
    await this.offers.adminUpdate(id, dto);
    return { id };
  }

  @Post(":id/offer/close")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "coloc_offer", idFrom: "param" })
  @ApiOperation({ summary: "Close a coloc's open offer" })
  async closeOffer(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.colocs.requireLiveColoc(id);
    await this.offers.close(id, user.sub);
    return { id };
  }

  @Delete(":id/offer")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "coloc_offer", idFrom: "param" })
  @ApiOperation({ summary: "Delete a coloc's open offer" })
  async deleteOffer(@Param("id", ParseUUIDPipe) id: string) {
    await this.colocs.requireLiveColoc(id);
    await this.offers.adminDelete(id);
    return { id };
  }

  @Delete(":id")
  @RequireGrant("application", GrantLevel.WRITE)
  @Audit({ entityType: "coloc", idFrom: "param" })
  @ApiOperation({ summary: "Delete a coloc" })
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.colocs.removeAdmin(id);
  }
}
