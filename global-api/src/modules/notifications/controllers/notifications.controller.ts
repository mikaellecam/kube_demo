import { Controller, Get, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { NotificationsService } from "../services/notifications.service";

/**
 * In-app notification feed. An A&C account sees its own org's feed (content
 * validated/refused); a student sees their own feed (e.g. shotgun results);
 * BDI / staff with the "application" or "events" grant see the validator feeds.
 */
@ApiTags("notifications")
@ApiBearerAuth()
@Controller("notifications")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.AC_ACCOUNT, AuthGroup.STUDENTS)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @AllowStudents()
  @ApiOperation({ summary: "Recent notifications for the current user + unread count" })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.notifications.listForUser(user);
  }

  @Post(":id/read")
  @AllowWhileCharterBlocked()
  @AllowStudents()
  @ApiOperation({ summary: "Mark a notification as read" })
  markRead(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.notifications.markRead(id, user);
  }
}
