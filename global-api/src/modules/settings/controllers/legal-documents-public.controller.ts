import { Controller, Get, Param, ParseEnumPipe } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { Public } from "@common/auth/decorators/public.decorator";
import { LegalDocumentsService } from "../services/legal-documents.service";
import { LegalDocumentSlug } from "../dto/legal-document.dto";

/**
 * The BDE's legal documents, rendered inside the mobile app.
 *
 * `@Public()` rather than `@AllowStudents()`, unlike every other student-facing
 * controller: a privacy policy you must create an account to read defeats its
 * own purpose — students have to be able to see what they're agreeing to before
 * they agree to it, and app-store review reaches it without a login. Nothing
 * here is confidential; the same text is published on bde.insahdf.fr.
 */
@ApiTags("settings")
@Controller("legal")
export class LegalDocumentsPublicController {
  constructor(private readonly service: LegalDocumentsService) {}

  // Fixed segment before the parameterised one (see the route-ordering trap).
  @Get()
  @Public()
  @ApiOperation({ summary: "List the legal documents that have been authored" })
  list() {
    return this.service.list();
  }

  @Get(":slug")
  @Public()
  @ApiOperation({ summary: "Get one legal document (markdown body)" })
  get(@Param("slug", new ParseEnumPipe(LegalDocumentSlug)) slug: LegalDocumentSlug) {
    return this.service.get(slug);
  }
}
