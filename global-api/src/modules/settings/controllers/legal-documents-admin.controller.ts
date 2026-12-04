import { Body, Controller, Param, ParseEnumPipe, Put } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { LegalDocumentsService } from "../services/legal-documents.service";
import { LegalDocumentSlug, UpdateLegalDocumentDto } from "../dto/legal-document.dto";

/**
 * BDI authoring of the legal documents. BDI-only — not the `application` grant
 * that covers the rest of the app's content: these are commitments the
 * association makes to its members, not editorial copy any staffer should be
 * able to reword.
 */
@ApiTags("settings")
@ApiBearerAuth()
@Controller("legal")
@AllowGroups(AuthGroup.BDI)
export class LegalDocumentsAdminController {
  constructor(private readonly service: LegalDocumentsService) {}

  @Put(":slug")
  @Audit({ entityType: "legal_document", action: "UPDATE", idFrom: "param", paramName: "slug" })
  @ApiOperation({ summary: "Create or update a legal document" })
  update(
    @Param("slug", new ParseEnumPipe(LegalDocumentSlug)) slug: LegalDocumentSlug,
    @Body() dto: UpdateLegalDocumentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.update(slug, dto, user.sub);
  }
}
