import { Module } from "@nestjs/common";
import { MandateModule } from "@common/mandate/mandate.module";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { ContentModule } from "@modules/application/content/content.module";
import { CarteModule } from "@modules/carte/carte.module";
import { EventsModule } from "@modules/events/events.module";
import { FeedModule } from "@modules/application/feed/feed.module";
import { TreasuryModule } from "@modules/treasury/treasury.module";
import { AcOrgDetailService } from "./services/ac-org-detail.service";
import { AcOrgDetailController } from "./controllers/ac-org-detail.controller";

/** Per-org BDE-side detail. Owns no tables. Replaces modules/org-profile. */
@Module({
  imports: [
    OrganizationsModule,
    ContentModule,
    CarteModule,
    EventsModule,
    FeedModule,
    TreasuryModule,
    MandateModule,
  ],
  providers: [AcOrgDetailService],
  controllers: [AcOrgDetailController],
})
export class OrgDetailModule {}
