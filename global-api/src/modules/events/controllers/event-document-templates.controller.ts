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
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { EventDocumentTemplatesService } from "../services/event-document-templates.service";
import {
  CreateDocumentTemplateDto,
  SaveWrittenContentDto,
  UpdateDocumentTemplateDto,
} from "../dto/event-project-document.dto";

const ENTITY = "event_document_template";

/**
 * The document templates (GENERAL-167), edited by every BDE member; same group
 * gate as the project space. `@Audit` on create, rename and delete only: a
 * content save carries the whole document, and autosave would fill the audit
 * log with copies of it.
 */
@ApiTags("events")
@ApiBearerAuth()
@Controller("event-document-templates")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class EventDocumentTemplatesController {
  constructor(private readonly templates: EventDocumentTemplatesService) {}

  @Get()
  @ApiOperation({ summary: "Every live template, by title" })
  list() {
    return this.templates.list();
  }

  @Post()
  @Audit({ entityType: ENTITY })
  @ApiOperation({ summary: "Add a template" })
  create(@Body() dto: CreateDocumentTemplateDto, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.create(dto, user);
  }

  @Get(":templateId")
  @ApiOperation({ summary: "A template with its content and the revision to save against" })
  findOne(@Param("templateId", ParseUUIDPipe) id: string) {
    return this.templates.findOne(id);
  }

  @Patch(":templateId")
  @Audit({ entityType: ENTITY, idFrom: "param", paramName: "templateId" })
  @ApiOperation({ summary: "Rename a template or change its description" })
  update(@Param("templateId", ParseUUIDPipe) id: string, @Body() dto: UpdateDocumentTemplateDto) {
    return this.templates.update(id, dto);
  }

  // Body up to 2 MB: main.ts raises the JSON limit for this route.
  @Put(":templateId/content")
  @ApiOperation({ summary: "Save a template's content; 409 if someone saved since baseRevision" })
  saveContent(
    @Param("templateId", ParseUUIDPipe) id: string,
    @Body() dto: SaveWrittenContentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.templates.saveContent(id, dto, user);
  }

  @Delete(":templateId")
  @HttpCode(204)
  @Audit({ entityType: ENTITY, idFrom: "param", paramName: "templateId" })
  @ApiOperation({ summary: "Delete a template; documents made from it keep their copy" })
  remove(@Param("templateId", ParseUUIDPipe) id: string) {
    return this.templates.remove(id);
  }
}
