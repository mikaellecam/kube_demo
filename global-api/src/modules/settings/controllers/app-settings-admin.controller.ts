import { Body, Controller, Put } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { AppSettingsService } from "../services/app-settings.service";
import { UpdateAppSettingsDto } from "../dto/app-settings.dto";

/** BDI authoring of the app-wide settings. Upserts the singleton row. */
@ApiTags("settings")
@ApiBearerAuth()
@Controller("settings")
@AllowGroups(AuthGroup.BDI)
export class AppSettingsAdminController {
  constructor(private readonly service: AppSettingsService) {}

  @Put()
  @Audit({ entityType: "app_settings", action: "UPDATE", singleton: true })
  @ApiOperation({ summary: "Update the app-wide settings" })
  update(@Body() dto: UpdateAppSettingsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.update(dto, user.sub);
  }
}
