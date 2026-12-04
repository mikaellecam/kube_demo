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
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { AuthGroup, GrantLevel } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { setStoredFileHeaders } from "@common/files/file-response";
import { AcDocumentsService } from "@modules/documents/services/ac-documents.service";
import { AcDocumentCategoriesService } from "@modules/documents/services/ac-document-categories.service";
import {
  AcDocumentQueryDto,
  CreateDocumentCategoryDto,
  UpdateDocumentCategoryDto,
} from "@modules/documents/dto/ac-document.dto";

/**
 * What the BDE may do with A&C documents: curate the vocabulary, and read.
 *
 * READ ONLY on an organization's own filings, forever, and gated on WRITE rather
 * than READ. The Documents module is explicitly not something the BDE validates
 * or requires, and an association's bilan financier, statuts and récépissé de
 * préfecture are its private legal papers, so browsing them is reserved to
 * whoever already administers the associations rather than to anyone who can
 * merely look at the list. Every access is audited as a READ, so opening one
 * leaves a trail naming who looked.
 *
 * There is deliberately no route here that creates, edits or deletes an
 * organization's documents.
 */
@ApiTags("assos-clubs")
@ApiBearerAuth()
@Controller("assos-clubs/documents")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class AcDocumentsAdminController {
  constructor(
    private readonly documents: AcDocumentsService,
    private readonly categories: AcDocumentCategoriesService,
  ) {}

  @Get("categories")
  @RequireGrant("assos-clubs", GrantLevel.READ)
  @ApiOperation({ summary: "The document types on offer" })
  listCategories() {
    return this.categories.list();
  }

  @Post("categories")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_document_category" })
  @ApiOperation({ summary: "Offer a new document type" })
  createCategory(@Body() dto: CreateDocumentCategoryDto) {
    return this.categories.create(dto);
  }

  @Patch("categories/:id")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_document_category", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Rename or reorder a document type" })
  updateCategory(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateDocumentCategoryDto) {
    return this.categories.update(id, dto);
  }

  @Delete("categories/:id")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_document_category", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Retire a document type" })
  archiveCategory(@Param("id", ParseUUIDPipe) id: string) {
    return this.categories.archive(id);
  }

  @Get("orgs/:orgId")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_document", action: "READ", idFrom: "param", paramName: "orgId" })
  @ApiOperation({ summary: "Read one organization's filing cabinet" })
  listForOrg(@Param("orgId", ParseUUIDPipe) orgId: string, @Query() query: AcDocumentQueryDto) {
    return this.documents.list(orgId, query);
  }

  @Get("orgs/:orgId/:id/file")
  @RequireGrant("assos-clubs", GrantLevel.WRITE)
  @Audit({ entityType: "ac_document", action: "READ", idFrom: "param" })
  @ApiOperation({ summary: "Open one of an organization's documents" })
  async download(
    @Param("orgId", ParseUUIDPipe) orgId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    // Scoped to the named org, so a document id belonging to a different
    // association 404s rather than resolving through this route.
    const file = await this.documents.documentForDownload(id, orgId);
    const stream = await this.documents.openFile(file);
    setStoredFileHeaders(res, file.mimeType, file.filename);
    stream.pipe(res);
  }
}
