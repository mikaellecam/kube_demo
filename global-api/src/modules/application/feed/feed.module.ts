import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { ContentModule } from "../content/content.module";
import { FeedService } from "./services/feed.service";
import { FeedController } from "./controllers/feed.controller";
import { FeedModerationController } from "./controllers/feed-moderation.controller";
import { FeedPublicController } from "./controllers/feed-public.controller";
import { FeedImagesController } from "./controllers/feed-images.controller";
import { FeedEventCrosspostListener } from "./listeners/event-crosspost.listener";

/**
 * News feed ("Actus") — the global, read-only editorial timeline that is the
 * mobile app's first screen. Owns `feed_posts`. Imports OrganizationsModule for
 * org names/types and ContentModule for `AppSubmissionsService.getLiveAcProfiles`
 * (A&C logos live in the live AC_PROFILE payload, not on the org table). Emits
 * `FEED_POST_PUBLISHED`, consumed by the notifications + push modules.
 */
@Module({
  imports: [OrganizationsModule, ContentModule],
  providers: [FeedService, FeedEventCrosspostListener],
  controllers: [
    FeedController,
    FeedModerationController,
    FeedPublicController,
    FeedImagesController,
  ],
  exports: [FeedService],
})
export class FeedModule {}
