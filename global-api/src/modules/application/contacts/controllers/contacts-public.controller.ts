import { Controller, Get } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { ContactsService } from "../services/contacts.service";

/**
 * Student-facing "À qui m'adresser ?" feed — the whole published tree (EMERGENCY
 * categories first), fetched once and cached on-device by the app. Read-only.
 */
@ApiTags("application")
@ApiBearerAuth()
@Controller("application/contacts")
export class ContactsPublicController {
  constructor(private readonly service: ContactsService) {}

  @Get()
  @AllowStudents()
  @ApiOperation({ summary: "Get the published 'À qui m'adresser ?' tree" })
  tree() {
    return this.service.getPublishedTree();
  }
}
