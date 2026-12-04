import { Controller, Get } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { AppSettingsService } from "../services/app-settings.service";

/** Student-facing app-wide settings (e.g. the BDE website URL). Read-only. */
@ApiTags("settings")
@ApiBearerAuth()
@Controller("settings")
export class AppSettingsPublicController {
  constructor(private readonly service: AppSettingsService) {}

  @Get()
  @AllowStudents()
  @ApiOperation({ summary: "Get the app-wide settings" })
  get() {
    return this.service.get();
  }
}
