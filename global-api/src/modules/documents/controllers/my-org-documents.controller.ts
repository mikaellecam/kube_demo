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
import { AcDocumentsService } from "../services/ac-documents.service";
import { AcDocumentCategoriesService } from "../services/ac-document-categories.service";
import { AcSetupService } from "../services/ac-setup.service";
import {
  AcDocumentQueryDto,
  AddAcDocumentVersionDto,
  AttachAssemblyDto,
  CopyAcDocumentDto,
  CopyMandateDocumentsDto,
  CreateAcDocumentDto,
  UpdateAcDocumentDto,
} from "../dto/ac-document.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * An A&C's own filing cabinet.
 *
 * A&C surface, so no `@RequireGrant`: an A&C bypasses GrantGuard by design and a
 * grant here would buy nothing while pushing these routes into the
 * grant-coverage reachability inventory. The org comes from the session through
 * `resolveTargetOrg`, never from the body.
 *
 * The module is optional and unpoliced. Nothing here is reviewed by the BDE, and
 * an association that never opens it loses nothing.
 */
@ApiTags("documents / my-org")
@ApiBearerAuth()
@Controller("my-org/documents")
@AllowGroups(AuthGroup.BDI, AuthGroup.AC_ACCOUNT)
@AcModule("organisation")
export class MyOrgDocumentsController {
  constructor(
    private readonly documents: AcDocumentsService,
    private readonly categories: AcDocumentCategoriesService,
    private readonly setupService: AcSetupService,
  ) {}

  // Fixed segments before the parameterised routes, or ParseUUIDPipe rejects
  // "categories" as a malformed uuid with a bare 400.
  @Get("setup")
  @ApiOperation({ summary: "Everything the onboarding checklist needs, in one call" })
  setup(@Query() query: AcDocumentQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.setupService.forOrg(resolveTargetOrg(user, query.orgId));
  }

  @Get("categories")
  @ApiOperation({ summary: "The document types on offer" })
  listCategories() {
    return this.categories.list();
  }

  @Get()
  @ApiOperation({ summary: "List this organization's documents" })
  list(@Query() query: AcDocumentQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.documents.list(resolveTargetOrg(user, query.orgId), query);
  }

  @Post()
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: AC_DOCUMENT_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @Audit({ entityType: "ac_document" })
  @ApiOperation({ summary: "File a document" })
  create(
    @Body() dto: CreateAcDocumentDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Query() query: AcDocumentQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.create(resolveTargetOrg(user, query.orgId), dto, file, user.sub);
  }

  @Post("copy-mandate")
  @Audit({ entityType: "ac_document" })
  @ApiOperation({ summary: "Roll a term's filing forward into the next one" })
  copyMandate(
    @Body() dto: CopyMandateDocumentsDto,
    @Query() query: AcDocumentQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.copyMandate(resolveTargetOrg(user, query.orgId), dto, user.sub);
  }

  @Get(":id")
  @ApiOperation({ summary: "One document" })
  findOne(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.documents.findOne(id, resolveMutationScope(user));
  }

  @Get(":id/file")
  @ApiOperation({ summary: "Download a document's current file" })
  async download(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    // Scoped to the caller's own org, so a guessed id from another association
    // 404s rather than resolving.
    const file = await this.documents.documentForDownload(id, resolveMutationScope(user));
    const stream = await this.documents.openFile(file);
    setStoredFileHeaders(res, file.mimeType, file.filename);
    stream.pipe(res);
  }

  @Get(":id/versions/:versionId/file")
  @ApiOperation({ summary: "Download a specific version" })
  async downloadVersion(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("versionId", ParseUUIDPipe) versionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    const file = await this.documents.documentForDownload(
      id,
      resolveMutationScope(user),
      versionId,
    );
    const stream = await this.documents.openFile(file);
    setStoredFileHeaders(res, file.mimeType, file.filename);
    stream.pipe(res);
  }

  @Post(":id/versions")
  @ThrottleUpload()
  @UseInterceptors(FileInterceptor("file", { limits: AC_DOCUMENT_UPLOAD_LIMITS }))
  @ApiConsumes("multipart/form-data")
  @Audit({ entityType: "ac_document", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Replace the file, keeping the previous version" })
  addVersion(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: AddAcDocumentVersionDto,
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.addVersion(id, resolveMutationScope(user), file, dto.note, user.sub);
  }

  @Patch(":id")
  @Audit({ entityType: "ac_document", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Retitle, recategorise or refile a document" })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateAcDocumentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.update(id, dto, resolveMutationScope(user));
  }

  @Delete(":id")
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "ac_document", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Retire a document" })
  archive(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.documents.archive(id, resolveMutationScope(user));
  }

  @Post(":id/restore")
  @Audit({ entityType: "ac_document", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Put a retired document back" })
  restore(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.documents.restore(id, resolveMutationScope(user));
  }

  @Post(":id/copy")
  @Audit({ entityType: "ac_document" })
  @ApiOperation({ summary: "Carry this document into another term" })
  copy(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: CopyAcDocumentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.copy(id, dto, resolveMutationScope(user), user.sub);
  }

  @Post(":id/assemblies")
  @Audit({ entityType: "ac_document", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Also file this document under an assemblée" })
  attach(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: AttachAssemblyDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.attachAssembly(id, dto.assemblyId, resolveMutationScope(user));
  }

  @Delete(":id/assemblies/:assemblyId")
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "ac_document", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Unfile this document from an assemblée" })
  detach(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("assemblyId", ParseUUIDPipe) assemblyId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.detachAssembly(id, assemblyId, resolveMutationScope(user));
  }
}
