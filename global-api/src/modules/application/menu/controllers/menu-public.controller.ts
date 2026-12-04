import { Controller, Get } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { MenuService } from "../services/menu.service";

/**
 * Student-facing menu entries: what the mobile app draws on its services hub and
 * its Profil page. Read-only and visible-only.
 *
 * A separate path from the admin controller ("application/menu") so that one
 * keeps clean CRUD routes.
 */
@ApiTags("application")
@ApiBearerAuth()
@Controller("application/menu-items")
export class MenuPublicController {
  constructor(private readonly service: MenuService) {}

  @Get()
  @AllowStudents()
  @ApiOperation({ summary: "List the visible menu entries for every screen" })
  list() {
    return this.service.listPublic();
  }
}
