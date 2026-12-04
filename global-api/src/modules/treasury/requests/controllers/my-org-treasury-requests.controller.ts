import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UploadedFiles,
  UseInterceptors,
} from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import { DOCUMENT_UPLOAD_LIMITS } from "@common/files/upload-limits";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import {
  MAX_REQUEST_ATTACHMENTS,
  TreasuryRequestsService,
} from "../services/treasury-requests.service";
import { CreateTreasuryRequestDto, TreasuryRequestQueryDto } from "../dto/treasury-request.dto";
import { setStoredFileHeaders } from "@common/files/file-response";
import { ThrottleUpload } from "@common/throttler/throttling";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * The A&C side of the treasury: declaring income received, and asking to spend.
 *
 * Same authorization stance as the read-only half (`my-org/treasury`): A&C
 * accounts only, no `treasury` grant, and the org is taken from the session.
 * A club may ask for anything; only the treasurer decides — see
 * `TreasuryRequestsAdminController`.
 */
@ApiTags("treasury / my-org")
@ApiBearerAuth()
@Controller("my-org/treasury/requests")
@AllowGroups(AuthGroup.AC_ACCOUNT)
@AcModule("treasury")
export class MyOrgTreasuryRequestsController {
  constructor(private readonly service: TreasuryRequestsService) {}

  @Get()
  @ApiOperation({ summary: "List this org's treasury requests" })
  list(@Query() query: TreasuryRequestQueryDto, @CurrentUser() user: AuthenticatedUser) {
    // `query.orgId` is ignored here by construction — the service scopes to the
    // session's org, so passing someone else's id changes nothing.
    return this.service.listForCaller(user, query);
  }

  @Post()
  @ThrottleUpload()
  @UseInterceptors(
    FilesInterceptor("attachments", MAX_REQUEST_ATTACHMENTS, {
      limits: DOCUMENT_UPLOAD_LIMITS,
    }),
  )
  @ApiConsumes("multipart/form-data")
  @Audit({ entityType: "treasury_request" })
  @ApiOperation({ summary: "Declare income received, or request permission to spend" })
  create(
    @Body() dto: CreateTreasuryRequestDto,
    @UploadedFiles() attachments: Express.Multer.File[] = [],
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.create(dto, attachments, user);
  }

  // Fixed segment before the parameterised routes (the ParseUUIDPipe trap does
  // not bite here — both are UUIDs — but keep the module's convention).
  @Get(":id/attachments/:attachmentId")
  @ApiOperation({ summary: "Download one of this org's own supporting documents" })
  async attachment(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("attachmentId", ParseUUIDPipe) attachmentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    // Scoped to the caller's own org AND to the money toggle, like the list.
    const file = await this.service.attachmentForCaller(id, attachmentId, user);
    const stream = await this.service.openAttachment(file);
    setStoredFileHeaders(res, file.mimeType, file.filename);
    stream.pipe(res);
  }

  @Post(":id/cancel")
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "treasury_request", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Withdraw one of this org's pending requests" })
  cancel(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.cancel(id, user);
  }
}
