import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { setStoredFileHeaders } from "@common/files/file-response";
import { AcChartersService } from "@modules/documents/services/ac-charters.service";
import { AcCharterStatusService } from "@modules/documents/services/ac-charter-status.service";
import { AcCharterRemindersService } from "@modules/documents/services/ac-charter-reminders.service";
import {
  AcCharterQueryDto,
  ExtendCharterDeadlineDto,
  RejectAcCharterDto,
} from "@modules/documents/dto/ac-charter.dto";

/**
 * The BDE's side of the association charter: the review queue, the compliance
 * board, and the two decisions that matter.
 *
 * Cross-org administration, so every route is gated on the assos-clubs grant and
 * the class admits BDE staff only. Reading the queue is READ; accepting or
 * refusing a charter, chasing an association and extending its deadline all
 * change whether an organization can write to the platform, so they are WRITE.
 *
 * The association's own half lives in modules/documents and is gated by session
 * org instead, with no grant at all.
 */
@ApiTags("assos-clubs")
@ApiBearerAuth()
@Controller("assos-clubs/charters")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class AcChartersAdminController {
  constructor(
    private readonly charters: AcChartersService,
    private readonly status: AcCharterStatusService,
    private readonly reminders: AcCharterRemindersService,
  ) {}

  // Fixed segments first: "board" would otherwise be caught by :id and rejected
  // as a malformed uuid with a bare 400.
  @Get("board")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "Every association with its derived charter state" })
  board() {
    return this.status.board();
  }

  @Get()
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "The charter review queue" })
  list(@Query() query: AcCharterQueryDto) {
    return this.charters.list(query);
  }

  @Post("remind/:orgId")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_charter_reminder" })
  @ApiOperation({ summary: "Chase one association about its charter deadline" })
  remind(@Param("orgId", ParseUUIDPipe) orgId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.reminders.remindOne(orgId, user.sub);
  }

  @Post("extend/:orgId")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_charter_extension" })
  @ApiOperation({ summary: "Push one association's block date back, with a reason" })
  extend(
    @Param("orgId", ParseUUIDPipe) orgId: string,
    @Body() dto: ExtendCharterDeadlineDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.charters.extend(orgId, dto, user.sub);
  }

  @Get(":id/file")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @Audit({ entityType: "ac_charter", action: "READ", idFrom: "param" })
  @ApiOperation({ summary: "Open a submitted charter to review it" })
  async download(@Param("id", ParseUUIDPipe) id: string, @Res() res: Response) {
    // No org restriction here, deliberately: the grant is the authorization, and
    // the read is audited so opening an association's signed charter leaves a
    // trail naming who looked.
    const file = await this.charters.fileFor(id);
    const stream = await this.charters.openFile(file);
    setStoredFileHeaders(res, file.mimeType, file.filename);
    stream.pipe(res);
  }

  @Post(":id/validate")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_charter", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Accept a charter, which lifts the write block" })
  validate(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.charters.validate(id, user.sub);
  }

  @Post(":id/reject")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_charter", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Refuse a charter, with a reason shown to the association" })
  reject(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: RejectAcCharterDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.charters.reject(id, dto.reason, user.sub);
  }
}
