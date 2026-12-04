import { Module } from "@nestjs/common";
import { SubscriptionsModule } from "@modules/subscriptions/subscriptions.module";
import { NotificationsService } from "./services/notifications.service";
import { NotificationsController } from "./controllers/notifications.controller";
import { ApplicationSubmissionNotificationListener } from "./listeners/application-submission.listener";
import { EventsNotificationListener } from "./listeners/events.listener";
import { FeedNotificationListener } from "./listeners/feed.listener";
import { TreasuryRequestNotificationListener } from "./listeners/treasury-request.listener";
import { CharterNotificationListener } from "./listeners/charter.listener";

/**
 * In-DB notification feed (no push). Listens to the application moderation and
 * events lifecycle events and surfaces them to BDE validators (audience feeds),
 * A&C accounts (per-org feed), and students (per-student feed, e.g. shotgun
 * results). `StudentsService` is injected for student-feed scoping (@Global).
 */
@Module({
  imports: [SubscriptionsModule],
  providers: [
    NotificationsService,
    ApplicationSubmissionNotificationListener,
    EventsNotificationListener,
    FeedNotificationListener,
    TreasuryRequestNotificationListener,
    CharterNotificationListener,
  ],
  controllers: [NotificationsController],
  exports: [NotificationsService],
})
export class NotificationsModule {}
