import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
} from "@nestjs/common";
import { FileFieldsInterceptor, FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import {
  AC_CHARTER_TEMPLATE_UPLOAD_LIMITS,
  AC_DOCUMENT_UPLOAD_LIMITS,
} from "@common/files/upload-limits";
import { setStoredFileHeaders } from "@common/files/file-response";
import { ThrottleUpload } from "@common/throttler/throttling";
import {
  AcCharterTemplatesService,
  type TemplateFormat,
} from "@modules/documents/services/ac-charter-templates.service";
import { AppSettingsService } from "@modules/settings/services/app-settings.service";
import { UpdateCharterLimitsDto } from "@modules/settings/dto/app-settings.dto";
import {
  CharterTemplateQueryDto,
  CreateCharterTemplateDto,
  PublishCharterTemplateDto,
} from "@modules/documents/dto/ac-charter.dto";

/**
 * The blank charters the BDE publishes for its organizations to print and sign.
 *
 * TWO SERIES, one for clubs and one for associations, each with its own version
 * numbering and its own version in force. Which one a draft belongs to is fixed
 * at upload by `CreateCharterTemplateDto.orgType` and never changes afterwards,
 * since the version it was numbered into belongs to that series.
 *
 * Upload and publish are two steps because publishing is the single most
 * consequential action in this feature: a version carrying a re-sign date
 * re-clocks every organization of that type at once. Uploading leaves a draft,
 * which is inert and can be replaced; publishing puts it in force, superseding
 * only its own series.
 */
@ApiTags("assos-clubs")
@ApiBearerAuth()
@Controller("assos-clubs/charter-templates")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class AcCharterTemplatesAdminController {
  constructor(
    private readonly templates: AcCharterTemplatesService,
    private readonly settings: AppSettingsService,
  ) {}

  // Fixed segments before `:id`, or ParseUUIDPipe rejects "limits" as a UUID.
  @Get("limits")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "The charter clocks in force. Null means that clock does not run." })
  limits() {
    return this.settings.charterLimits();
  }

  @Put("limits")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "app_settings", action: "UPDATE" })
  @ApiOperation({ summary: "Set or clear the charter clocks. Null on a field turns it off." })
  setLimits(@Body() dto: UpdateCharterLimitsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.settings.updateCharterLimits(dto, user.sub);
  }

  @Get()
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "Every version of both blank charters" })
  list(@Query() query: CharterTemplateQueryDto) {
    return this.templates.list(query.orgType);
  }

  @Post()
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @ThrottleUpload()
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: "file", maxCount: 1 },
        { name: "docx", maxCount: 1 },
      ],
      { limits: AC_CHARTER_TEMPLATE_UPLOAD_LIMITS },
    ),
  )
  @ApiConsumes("multipart/form-data")
  @Audit({ entityType: "ac_charter_template" })
  @ApiOperation({ summary: "Upload a new version as a draft: the PDF, plus its .docx copy if any" })
  create(
    @Body() dto: CreateCharterTemplateDto,
    @UploadedFiles() files: { file?: Express.Multer.File[]; docx?: Express.Multer.File[] },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const file = files?.file?.[0];
    if (!file) throw new BadRequestException("Le fichier de la charte est requis.");
    return this.templates.create(dto, file, files.docx?.[0], user.sub);
  }

  @Put(":id/docx")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: AC_DOCUMENT_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @Audit({ entityType: "ac_charter_template", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Attach or replace the .docx copy of a version" })
  attachDocx(
    @Param("id", ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    if (!file) throw new BadRequestException("Le fichier .docx est requis.");
    return this.templates.attachDocx(id, file);
  }

  @Get(":id/file")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "Download a version of the blank charter as PDF" })
  download(@Param("id", ParseUUIDPipe) id: string, @Res() res: Response) {
    return this.send(id, "pdf", res);
  }

  @Get(":id/docx")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "Download a version of the blank charter as .docx" })
  downloadDocx(@Param("id", ParseUUIDPipe) id: string, @Res() res: Response) {
    return this.send(id, "docx", res);
  }

  @Post(":id/publish")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_charter_template", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Put this version in force, optionally with a re-sign deadline" })
  publish(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: PublishCharterTemplateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.templates.publish(id, dto, user.sub);
  }

  private async send(id: string, format: TemplateFormat, res: Response) {
    const file = await this.templates.fileFor(id, format);
    const stream = await this.templates.openFile(file);
    setStoredFileHeaders(res, file.mimeType, file.filename);
    stream.pipe(res);
  }

  @Delete(":id")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "ac_charter_template", idFrom: "param" })
  @ApiOperation({ summary: "Delete a draft or a superseded version nobody signed" })
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.templates.remove(id);
  }
}
