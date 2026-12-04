import { Module } from "@nestjs/common";
import { CatalogueModule } from "./catalogue/catalogue.module";
import { OverviewModule } from "./overview/overview.module";
import { OrgDetailModule } from "./org-detail/org-detail.module";
import { AcFichesModule } from "./fiches/ac-fiches.module";
import { AcRostersAdminModule } from "./rosters/ac-rosters-admin.module";
import { AcCategoriesAdminModule } from "./categories/ac-categories-admin.module";
import { AcDocumentsAdminModule } from "./documents/ac-documents-admin.module";
import { AcAccessAdminModule } from "./access/ac-access-admin.module";

/**
 * Assos & Clubs: the BDE's administration of its clubs and associations.
 *
 * WHY THIS DOMAIN EXISTS. Org scoping only ever had two states, `orgId = null`
 * (the BDE itself) and `orgId = <one org>` (an A&C service account). "Every
 * club, as the BDE's pôle A&C" was a third state with no representation, so the
 * only way to do the job was to hold the `bdi` group, which also hands out
 * treasury, cotisants, student records, the audit log and the permissions
 * screen. This domain is that third state, gated by the single `assos-clubs`
 * grant.
 *
 * IT OWNS NO TABLES. Every controller here composes the owning domains'
 * services, the way modules/treasury/my-org and the old modules/org-profile do.
 * `organizations`, `ac_categories`, `org_categories`, `org_memberships`,
 * `app_submissions`, `places`, `events` and `feed_posts` all keep their owners.
 *
 * TWO RULES THAT LOOK LIKE STYLE AND ARE NOT:
 *
 * 1. Every controller is `@AllowGroups(BDI, BDE_STAFF)` and mentions AC_ACCOUNT
 *    nowhere. The A&C-facing surfaces (rosters, fiche self-service, org
 *    categories, my-place) stay in their own modules, untouched. Widening one of
 *    those instead of adding a controller here would be a no-op for A&C accounts
 *    (they bypass GrantGuard) while pushing its routes into the
 *    `grant-coverage.spec.ts` reachability inventory and blunting that tripwire.
 *
 * 2. No controller here declares a bare `:param` at depth 1, which is why the
 *    routes are `assos-clubs/overview` and `assos-clubs/orgs/:orgId` rather than
 *    one controller with `@Get("overview")` and `@Get(":orgId")`. Across
 *    controllers, declaration order is module-import order and therefore
 *    invisible: merging them would make `/assos-clubs/overview` return a bare
 *    400 from ParseUUIDPipe, with no body and nothing wrong at the call site.
 *
 * Nothing outside the domain consumes it, so it exports nothing.
 */
@Module({
  imports: [
    CatalogueModule,
    OverviewModule,
    OrgDetailModule,
    AcFichesModule,
    AcRostersAdminModule,
    AcCategoriesAdminModule,
    AcDocumentsAdminModule,
    AcAccessAdminModule,
  ],
})
export class AssosClubsModule {}
