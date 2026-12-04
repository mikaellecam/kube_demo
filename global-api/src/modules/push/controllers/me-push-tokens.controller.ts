import { Body, Controller, Delete, HttpCode, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { type AuthenticatedUser } from "@common/auth/types";
import { PushDevicesService } from "../services/push-devices.service";
import { RegisterPushTokenDto, RemovePushTokenDto } from "../dto/push-token.dto";

/** Mobile registers/refreshes its Expo push token here (and removes it on logout). */
@ApiTags("push")
@ApiBearerAuth()
@Controller("me/push-tokens")
export class MePushTokensController {
  constructor(private readonly devices: PushDevicesService) {}

  @Post()
  @AllowStudents()
  @HttpCode(204)
  @ApiOperation({ summary: "Register/refresh this device's Expo push token" })
  async register(@Body() dto: RegisterPushTokenDto, @CurrentUser() user: AuthenticatedUser) {
    await this.devices.register({
      userId: user.sub,
      email: user.email,
      token: dto.token,
      platform: dto.platform,
    });
  }

  @Delete()
  @AllowStudents()
  @HttpCode(204)
  @ApiOperation({ summary: "Remove this device's token (logout)" })
  async remove(@Body() dto: RemovePushTokenDto, @CurrentUser() user: AuthenticatedUser) {
    await this.devices.removeToken(dto.token, user.sub);
  }
}
