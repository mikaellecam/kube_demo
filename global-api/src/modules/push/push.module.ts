import { Module } from "@nestjs/common";
import { NotificationsModule } from "@modules/notifications/notifications.module";
import { SubscriptionsModule } from "@modules/subscriptions/subscriptions.module";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { PushDevicesService } from "./services/push-devices.service";
import { PushSenderService } from "./services/push-sender.service";
import { AudienceService } from "./services/audience.service";
import { CommunicationsService } from "./services/communications.service";
import { PushResultsListener } from "./listeners/push-results.listener";
import { EventSubscriptionsPushListener } from "./listeners/event-subscriptions.listener";
import { FeedSubscriptionsPushListener } from "./listeners/feed-subscriptions.listener";
import { ColocTransferPushListener } from "./listeners/coloc-transfer.listener";
import { MePushTokensController } from "./controllers/me-push-tokens.controller";
import { CommunicationsController } from "./controllers/communications.controller";

/**
 * Push delivery (Expo Push) over the in-DB notifications. Owns device tokens +
 * campaigns; sends automatic transactional pushes (shotgun results) via a
 * listener and manual broadcasts via the communications controller. Imports
 * NotificationsModule for `NotificationsService`, OrganizationsModule for the
 * broadcast sender's name; `StudentsService` is @Global.
 */
@Module({
  imports: [NotificationsModule, SubscriptionsModule, OrganizationsModule],
  providers: [
    PushDevicesService,
    PushSenderService,
    AudienceService,
    CommunicationsService,
    PushResultsListener,
    EventSubscriptionsPushListener,
    FeedSubscriptionsPushListener,
    ColocTransferPushListener,
  ],
  controllers: [MePushTokensController, CommunicationsController],
})
export class PushModule {}
