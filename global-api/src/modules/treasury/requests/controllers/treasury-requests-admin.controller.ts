import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { TreasuryRequestsService } from "../services/treasury-requests.service";
import {
  ApproveTreasuryRequestDto,
  RejectTreasuryRequestDto,
  TreasuryRequestQueryDto,
} from "../dto/treasury-request.dto";
import { setStoredFileHeaders } from "@common/files/file-response";

/**
 * The treasurer's review queue for A&C requests.
 *
 * Gated exactly like NDF validation — reading needs `treasury` READ, deciding
 * needs `treasury` WRITE (BDI passes by bypass). Approving an income declaration
 * writes to the BDE's ledger and approving a spend request commits the BDE's
 * money, so both are the treasurer's call and nobody else's.
 */
@ApiTags("treasury / requests")
@ApiBearerAuth()
@Controller("treasury/requests")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class TreasuryRequestsAdminController {
  constructor(private readonly service: TreasuryRequestsService) {}

  @Get()
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Review queue: A&C income declarations and spend requests" })
  list(@Query() query: TreasuryRequestQueryDto) {
    return this.service.listAll(query);
  }

  @Get(":id/attachments/:attachmentId")
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "Download a supporting document (devis, receipt…)" })
  async attachment(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("attachmentId", ParseUUIDPipe) attachmentId: string,
    @Res() res: Response,
  ) {
    // No org restriction: the treasury grant is the authorization here, and a
    // reviewer must be able to open the justification they are deciding on.
    const file = await this.service.attachmentForDownload(id, attachmentId);
    const stream = await this.service.openAttachment(file);
    setStoredFileHeaders(res, file.mimeType, file.filename);
    stream.pipe(res);
  }

  @Post(":id/approve")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "treasury_request", action: "UPDATE", idFrom: "param" })
  @ApiOperation({
    summary: "Approve, optionally correcting the declaration — it becomes a ledger entry",
  })
  approve(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: ApproveTreasuryRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.approve(id, user, dto);
  }

  @Post(":id/reject")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "treasury_request", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Reject with a reason (shown to the A&C)" })
  reject(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: RejectTreasuryRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.reject(id, dto.reason, user);
  }
}
