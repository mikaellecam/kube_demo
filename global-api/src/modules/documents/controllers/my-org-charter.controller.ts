import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { AC_DOCUMENT_UPLOAD_LIMITS } from "@common/files/upload-limits";
import { setStoredFileHeaders } from "@common/files/file-response";
import { ThrottleUpload } from "@common/throttler/throttling";
import {
  resolveMutationScope,
  resolveTargetOrg,
} from "@modules/rosters/controllers/rosters.controller";
import { AcChartersService } from "../services/ac-charters.service";
import { AcCharterStatusService } from "../services/ac-charter-status.service";
import {
  AcCharterTemplatesService,
  type TemplateFormat,
} from "../services/ac-charter-templates.service";
import { AcDocumentQueryDto } from "../dto/ac-document.dto";
import { SubmitAcCharterDto } from "../dto/ac-charter.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * The organization's side of the charter: read where you stand, download the
 * blank, upload the signed scan, withdraw a mistake. Clubs and associations both
 * arrive here, each resolving its own charter from its own type.
 *
 * Every route here survives the charter write block, and that is the point. A
 * gate whose only exit is behind the gate is a lockout, so the routes that lift
 * the block cannot require it to be lifted. `GET status` in particular is never
 * gated: a blocked organization must be able to read why it is blocked.
 */
@ApiTags("documents / my-org")
@ApiBearerAuth()
@Controller("my-org/charter")
@AllowGroups(AuthGroup.BDI, AuthGroup.AC_ACCOUNT)
export class MyOrgCharterController {
  constructor(
    private readonly charters: AcChartersService,
    private readonly status: AcCharterStatusService,
    private readonly templates: AcCharterTemplatesService,
  ) {}

  @Get("status")
  @ApiOperation({ summary: "Where this organization stands on its charter" })
  charterStatus(@Query() query: AcDocumentQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.status.forOrg(resolveTargetOrg(user, query.orgId));
  }

  /**
   * Resolved from the caller's own organization type, never from a parameter: a
   * club downloads the club charter and an association the association one, and
   * neither can ask for the other's. 404s until the BDE publishes that type's.
   */
  @Get("template")
  @AcModule("organisation")
  @ApiOperation({ summary: "Download the blank charter to print and sign" })
  template(
    @Query() query: AcDocumentQueryDto,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    return this.sendTemplate(resolveTargetOrg(user, query.orgId), "pdf", res);
  }

  @Get("template/docx")
  @AcModule("organisation")
  @ApiOperation({ summary: "Download the blank charter as an editable Word file" })
  templateDocx(
    @Query() query: AcDocumentQueryDto,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    return this.sendTemplate(resolveTargetOrg(user, query.orgId), "docx", res);
  }

  private async sendTemplate(orgId: string, format: TemplateFormat, res: Response) {
    const file = await this.templates.currentFileForOrg(orgId, format);
    const stream = await this.templates.openFile(file);
    setStoredFileHeaders(res, file.mimeType, file.filename);
    stream.pipe(res);
  }

  @Get()
  @AcModule("organisation")
  @ApiOperation({ summary: "This organization's charter history" })
  list(@Query() query: AcDocumentQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.charters.listForOrg(resolveTargetOrg(user, query.orgId));
  }

  @Post()
  @AcModule("organisation")
  @AllowWhileCharterBlocked()
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: AC_DOCUMENT_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @Audit({ entityType: "ac_charter" })
  @ApiOperation({ summary: "Upload the charter signed by the president" })
  submit(
    @Body() dto: SubmitAcCharterDto,
    @UploadedFile() file: Express.Multer.File,
    @Query() query: AcDocumentQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.charters.submit(resolveTargetOrg(user, query.orgId), dto, file, user.sub);
  }

  @Get(":id/file")
  @AcModule("organisation")
  @ApiOperation({ summary: "Download one of this organization's own charters" })
  async download(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    const file = await this.charters.fileFor(id, resolveMutationScope(user));
    const stream = await this.charters.openFile(file);
    setStoredFileHeaders(res, file.mimeType, file.filename);
    stream.pipe(res);
  }

  @Post(":id/withdraw")
  @AcModule("organisation")
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "ac_charter", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Take a pending charter back out of the BDE queue" })
  withdraw(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.charters.withdraw(id, resolveMutationScope(user));
  }
}
