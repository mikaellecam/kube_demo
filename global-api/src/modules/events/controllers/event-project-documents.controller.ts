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
  Put,
  Res,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { ThrottleUpload } from "@common/throttler/throttling";
import {
  EVENT_PROJECT_DOCUMENT_UPLOAD_LIMITS,
  IMAGE_UPLOAD_LIMITS,
} from "@common/files/upload-limits";
import { setStoredFileHeaders } from "@common/files/file-response";
import { EventProjectDocumentsService } from "../services/event-project-documents.service";
import {
  AddProjectDocumentVersionDto,
  CreateFromTemplateDto,
  CreateProjectDocumentDto,
  CreateWrittenDocumentDto,
  SaveWrittenContentDto,
  UpdateProjectDocumentDto,
} from "../dto/event-project-document.dto";

/**
 * An event project's documents (GENERAL-165). Same gate as the project: BDI and
 * BDE staff by group. Restricted documents are narrowed further in the service,
 * on every route, to the bureau and the project's responsables. No `@Audit`: the
 * service writes the project's activity feed itself.
 */
@ApiTags("events")
@ApiBearerAuth()
@Controller("event-projects/:projectId/documents")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class EventProjectDocumentsController {
  constructor(private readonly documents: EventProjectDocumentsService) {}

  // ── Fixed segments first (route-ordering rule) ─────────────────────────────

  @Get()
  @ApiOperation({
    summary: "The project's documents the caller may see, and whether they see restricted ones",
  })
  list(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.list(projectId, user);
  }

  @Get("categories")
  @ApiOperation({ summary: "Document categories already in use, for suggestions" })
  categories() {
    return this.documents.categories();
  }

  @Get("trash")
  @ApiOperation({ summary: "The project's deleted documents the caller may see" })
  trash(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.trash(projectId, user);
  }

  @Post()
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: EVENT_PROJECT_DOCUMENT_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "File a document (its first version)" })
  create(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Body() dto: CreateProjectDocumentDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.create(projectId, dto, file, user);
  }

  @Post("written")
  @ApiOperation({ summary: "Start a document in the word processor (GENERAL-166)" })
  createWritten(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Body() dto: CreateWrittenDocumentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.createWritten(projectId, dto, user);
  }

  @Post("from-template")
  @ApiOperation({ summary: "Start a written document from a template, project fields filled in" })
  createFromTemplate(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Body() dto: CreateFromTemplateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.createFromTemplate(projectId, dto, user);
  }

  // ── Parameterized ──────────────────────────────────────────────────────────

  @Get(":documentId/content")
  @ApiOperation({ summary: "A written document's content and the revision to save against" })
  content(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("documentId", ParseUUIDPipe) documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.content(projectId, documentId, user);
  }

  // Body up to 2 MB: main.ts raises the JSON limit for this one route.
  @Put(":documentId/content")
  @ApiOperation({ summary: "Save a written document; 409 if someone saved since baseRevision" })
  saveContent(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("documentId", ParseUUIDPipe) documentId: string,
    @Body() dto: SaveWrittenContentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.saveContent(projectId, documentId, dto, user);
  }

  @Post(":documentId/images")
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: IMAGE_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Store an image for a written document; returns its URL" })
  uploadImage(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("documentId", ParseUUIDPipe) documentId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.uploadImage(projectId, documentId, file, user);
  }

  @Get(":documentId/images/:filename")
  @ApiOperation({ summary: "An image of a written document, behind the document's visibility" })
  async image(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("documentId", ParseUUIDPipe) documentId: string,
    @Param("filename") filename: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    const { stream, mimeType } = await this.documents.imageFile(
      projectId,
      documentId,
      filename,
      user,
    );
    setStoredFileHeaders(res, mimeType, filename);
    stream.pipe(res);
  }

  @Patch(":documentId")
  @ApiOperation({ summary: "Edit a document's title, category, description or restriction" })
  update(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("documentId", ParseUUIDPipe) documentId: string,
    @Body() dto: UpdateProjectDocumentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.update(projectId, documentId, dto, user);
  }

  @Delete(":documentId")
  @HttpCode(204)
  @ApiOperation({ summary: "Delete a document (soft, restorable; the files are kept)" })
  remove(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("documentId", ParseUUIDPipe) documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.remove(projectId, documentId, user);
  }

  @Post(":documentId/restore")
  @ApiOperation({ summary: "Bring a deleted document back" })
  restore(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("documentId", ParseUUIDPipe) documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.restore(projectId, documentId, user);
  }

  @Get(":documentId/versions")
  @ApiOperation({ summary: "Every version of a document, newest first" })
  versions(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("documentId", ParseUUIDPipe) documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.versions(projectId, documentId, user);
  }

  @Post(":documentId/versions")
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: EVENT_PROJECT_DOCUMENT_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Upload a new version; the previous ones are kept" })
  addVersion(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("documentId", ParseUUIDPipe) documentId: string,
    @Body() dto: AddProjectDocumentVersionDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.addVersion(projectId, documentId, file, dto.note, user);
  }

  @Get(":documentId/file")
  @ApiOperation({ summary: "Download the current version" })
  async download(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("documentId", ParseUUIDPipe) documentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    const file = await this.documents.fileFor(projectId, documentId, user);
    const stream = await this.documents.openFile(file);
    setStoredFileHeaders(res, file.mimeType, file.filename);
    stream.pipe(res);
  }

  @Get(":documentId/versions/:versionId/file")
  @ApiOperation({ summary: "Download one version" })
  async downloadVersion(
    @Param("projectId", ParseUUIDPipe) projectId: string,
    @Param("documentId", ParseUUIDPipe) documentId: string,
    @Param("versionId", ParseUUIDPipe) versionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    const file = await this.documents.fileFor(projectId, documentId, user, versionId);
    const stream = await this.documents.openFile(file);
    setStoredFileHeaders(res, file.mimeType, file.filename);
    stream.pipe(res);
  }
}
