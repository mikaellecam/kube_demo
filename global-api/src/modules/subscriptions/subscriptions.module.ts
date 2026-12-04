import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { SubscriptionsService } from "./services/subscriptions.service";
import { NotificationPreferencesService } from "./services/notification-preferences.service";
import { MeSubscriptionsController } from "./controllers/me-subscriptions.controller";
import { MeNotificationPreferencesController } from "./controllers/me-notification-preferences.controller";
import { AdminStudentSubscriptionsController } from "./controllers/admin-student-subscriptions.controller";

/**
 * Student notification demand-side: A&C event subscriptions (`org_subscriptions`)
 * + global notification-category toggles (`notification_preferences`). Exposes
 * both services so the notifications/push modules can fan out to subscribers and
 * gate pushes by category. Imports OrganizationsModule to validate that only A&C
 * orgs are subscribable; `StudentsService` is @Global.
 */
@Module({
  imports: [OrganizationsModule],
  providers: [SubscriptionsService, NotificationPreferencesService],
  controllers: [
    MeSubscriptionsController,
    MeNotificationPreferencesController,
    AdminStudentSubscriptionsController,
  ],
  exports: [SubscriptionsService, NotificationPreferencesService],
})
export class SubscriptionsModule {}
