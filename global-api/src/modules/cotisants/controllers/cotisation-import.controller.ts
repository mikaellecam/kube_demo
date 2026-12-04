import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { BdiOnly } from "@common/auth/decorators/bdi-only.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { ThrottleUpload } from "@common/throttler/throttling";
import { COTISATION_IMPORT_UPLOAD_LIMITS } from "@common/files/upload-limits";
import { CotisationImportService } from "../services/cotisation-import.service";
import {
  CommitCotisationImportDto,
  CotisationImportRowQueryDto,
  CotisationMappingDto,
  CreateCotisationImportDto,
  UpdateCotisationImportDto,
  UpdateCotisationImportRowDto,
} from "../dto/cotisation-import.dto";

/**
 * Importing the rentrée's paper cotisation sheet.
 *
 * BDI only, and that is a real boundary rather than a formality: one commit
 * creates hundreds of rows in `students`, the canonical person table, and posts
 * hundreds of payments into the compta détaillée and the caisse. Creating a
 * single student is already BDI-only on `POST /students`; doing it three hundred
 * times at once cannot be looser.
 *
 * Mounted at `cotisation-imports` rather than under `cotisants/` on purpose.
 * `CotisantsController` declares `@Get(":id")`, and a sibling path would be
 * matched by it depending on controller registration order, returning a 400 from
 * its ParseUUIDPipe with nothing useful in the body.
 *
 * Route order follows the house rule: fixed segments first, and multi-segment
 * parameterised routes before the bare `:id` of the same verb.
 */
@ApiTags("cotisation-imports")
@ApiBearerAuth()
@Controller("cotisation-imports")
@AllowGroups(AuthGroup.BDI)
@BdiOnly()
export class CotisationImportController {
  constructor(private readonly service: CotisationImportService) {}

  @Post("parse")
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: COTISATION_IMPORT_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Inspect an upload: sheets, headers, a suggested mapping, and (with a mapping) the date sections and a preview. Stores nothing.",
  })
  parse(@UploadedFile() file: Express.Multer.File | undefined, @Body() dto: CotisationMappingDto) {
    return this.service.parse(file, dto);
  }

  @Post()
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: COTISATION_IMPORT_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @Audit({ entityType: "cotisation_import" })
  @ApiOperation({ summary: "Import a sheet and match every line, ready for review" })
  create(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: CreateCotisationImportDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.create(file, dto, user.sub);
  }

  @Get()
  @ApiOperation({ summary: "Every import, newest first" })
  list() {
    return this.service.list();
  }

  @Post(":id/rescore")
  @HttpCode(200)
  @Audit({ entityType: "cotisation_import", idFrom: "param" })
  @ApiOperation({
    summary: "Re-run the matcher over undecided lines, picking up students who signed up since",
  })
  rescore(@Param("id", ParseUUIDPipe) id: string) {
    return this.service.rescore(id);
  }

  @Post(":id/commit")
  @HttpCode(200)
  @Audit({ entityType: "cotisation_import", idFrom: "param" })
  @ApiOperation({ summary: "Record the decided lines as cotisations, a chunk at a time" })
  commit(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: CommitCotisationImportDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.commit(id, user, dto);
  }

  @Get(":id/rows/next")
  @ApiOperation({ summary: "The next line awaiting a decision, for the triage queue" })
  next(@Param("id", ParseUUIDPipe) id: string) {
    return this.service.nextPending(id);
  }

  @Get(":id/rows")
  @ApiOperation({ summary: "The lines of one import, filterable by decision and outcome" })
  rows(@Param("id", ParseUUIDPipe) id: string, @Query() query: CotisationImportRowQueryDto) {
    return this.service.rows(id, query);
  }

  @Get(":id")
  @ApiOperation({ summary: "One import with its progress counts" })
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.service.findOne(id);
  }

  @Patch(":id/rows/:rowId")
  @Audit({ entityType: "cotisation_import_row", idFrom: "param" })
  @ApiOperation({ summary: "Decide one line, or correct what the parser read" })
  updateRow(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("rowId", ParseUUIDPipe) rowId: string,
    @Body() dto: UpdateCotisationImportRowDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.updateRow(id, rowId, dto, user.sub);
  }

  @Patch(":id")
  @Audit({ entityType: "cotisation_import", idFrom: "param" })
  @ApiOperation({ summary: "Rename an import, or flip the mobile claim switch" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateCotisationImportDto) {
    return this.service.update(id, dto);
  }

  @Delete(":id/purge")
  @Audit({ entityType: "cotisation_import", action: "DELETE", idFrom: "param" })
  @HttpCode(204)
  @ApiOperation({ summary: "Erase an import and its lines for good (post-import teardown)" })
  async purge(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.service.purge(id, user.sub);
  }
}
