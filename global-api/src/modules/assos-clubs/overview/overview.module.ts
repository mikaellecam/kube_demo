import { Module } from "@nestjs/common";
import { MandateModule } from "@common/mandate/mandate.module";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { ContentModule } from "@modules/application/content/content.module";
import { FeedModule } from "@modules/application/feed/feed.module";
import { CarteModule } from "@modules/carte/carte.module";
import { EventsModule } from "@modules/events/events.module";
import { SubscriptionsModule } from "@modules/subscriptions/subscriptions.module";
import { TreasuryModule } from "@modules/treasury/treasury.module";
import { AcOverviewService } from "./services/ac-overview.service";
import { AcOverviewController } from "./controllers/ac-overview.controller";

/**
 * Read-only composition over every domain a club touches. Owns no tables.
 * `OrgMembershipsService` and `ServiceAccountsService` come from @Global modules
 * (memberships, auth) so they need no import here.
 */
@Module({
  imports: [
    OrganizationsModule,
    ContentModule,
    FeedModule,
    CarteModule,
    EventsModule,
    SubscriptionsModule,
    TreasuryModule,
    MandateModule,
  ],
  providers: [AcOverviewService],
  controllers: [AcOverviewController],
})
export class OverviewModule {}
