import { Body, Controller, Get, NotFoundException, Put } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { RequireVerifiedStudent } from "@common/auth/decorators/require-verified-student.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { type AuthenticatedUser } from "@common/auth/types";
import { StudentsService } from "@modules/students/services/students.service";
import {
  NotificationPreferencesService,
  type NotificationCategory,
} from "../services/notification-preferences.service";
import { SetNotificationPreferenceDto } from "../dto/notification-preference.dto";

/**
 * Student self-service global notification-category toggles (BDE announcements,
 * shotguns). Defaults are ON; a stored `false` mutes that category's push.
 */
@ApiTags("subscriptions")
@ApiBearerAuth()
@Controller("me/notification-preferences")
export class MeNotificationPreferencesController {
  constructor(
    private readonly preferences: NotificationPreferencesService,
    private readonly students: StudentsService,
  ) {}

  private async requireStudentId(user: AuthenticatedUser): Promise<string> {
    const id = await this.students.findIdByAuthUser(user.sub);
    if (!id) throw new NotFoundException("Aucun profil étudiant n'est lié à ce compte.");
    return id;
  }

  @Get()
  @AllowStudents()
  @ApiOperation({ summary: "Get this student's notification-category toggles" })
  async get(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Record<NotificationCategory, boolean>> {
    const studentId = await this.requireStudentId(user);
    return this.preferences.getPreferences(studentId);
  }

  @Put()
  @RequireVerifiedStudent()
  @AllowStudents()
  @ApiOperation({ summary: "Set one notification-category toggle" })
  async set(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SetNotificationPreferenceDto,
  ): Promise<Record<NotificationCategory, boolean>> {
    const studentId = await this.requireStudentId(user);
    await this.preferences.setPreference(studentId, dto.category, dto.enabled);
    return this.preferences.getPreferences(studentId);
  }
}
