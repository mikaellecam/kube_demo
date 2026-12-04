import { Module } from "@nestjs/common";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { ThrottlerModule } from "@nestjs/throttler";
import { redisThrottlerStorage } from "@common/throttler/fail-open-storage";
import { envOptional } from "@common/config/env";
import { THROTTLER_TIERS } from "@common/throttler/throttling";
import { DatabaseModule } from "@common/database/database.module";
import { AuthModule } from "@common/auth/auth.module";
import { AuditModule } from "@common/audit/audit.module";
import { FilesModule } from "@common/files/files.module";
import { CryptoModule } from "@common/crypto/crypto.module";
import { MailModule } from "@common/mail/mail.module";
import { PdfModule } from "@common/pdf/pdf.module";
import { XlsxModule } from "@common/xlsx/xlsx.module";
import { HealthModule } from "@common/health/health.module";
import { MandateModule } from "@common/mandate/mandate.module";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { PermissionsModule } from "@modules/permissions/permissions.module";
import { CotisantsModule } from "@modules/cotisants/cotisants.module";
import { RostersModule } from "@modules/rosters/rosters.module";
import { AcStructureModule } from "@modules/ac-structure/ac-structure.module";
import { AcAccessModule } from "@modules/ac-access/ac-access.module";
import { StudentsModule } from "@modules/students/students.module";
import { AccountModule } from "@modules/account/account.module";
import { MembershipsModule } from "@modules/memberships/memberships.module";
import { DocumentsModule } from "@modules/documents/documents.module";
import { AcTimelineModule } from "@modules/ac-timeline/ac-timeline.module";
import { EcoleModule } from "@modules/ecole/ecole.module";
import { BdeModule } from "@modules/bde/bde.module";
import { ReimbursementProfilesModule } from "@modules/reimbursement-profiles/reimbursement-profiles.module";
import { AssosClubsModule } from "@modules/assos-clubs/assos-clubs.module";
import { TreasuryModule } from "@modules/treasury/treasury.module";
import { ApplicationModule } from "@modules/application/application.module";
import { NotificationsModule } from "@modules/notifications/notifications.module";
import { EventsModule } from "@modules/events/events.module";
import { PermanencesModule } from "@modules/permanences/permanences.module";
import { PushModule } from "@modules/push/push.module";
import { SubscriptionsModule } from "@modules/subscriptions/subscriptions.module";
import { CarteModule } from "@modules/carte/carte.module";
import { MemberCardModule } from "@modules/member-card/member-card.module";
import { SettingsModule } from "@modules/settings/settings.module";
import { VaultModule } from "@modules/vault/vault.module";
import { InventoryModule } from "@modules/inventory/inventory.module";

@Module({
  imports: [
    // Global infrastructure
    EventEmitterModule.forRoot(),
    // In-memory counters unless REDIS_URL is set. In memory, each replica keeps
    // its own counters, so every limit is multiplied by the replica count; Redis
    // shares them across replicas, failing open if Redis is down.
    ThrottlerModule.forRoot({
      throttlers: THROTTLER_TIERS,
      storage: envOptional("REDIS_URL")
        ? redisThrottlerStorage(envOptional("REDIS_URL")!)
        : undefined,
    }),
    DatabaseModule,
    AuthModule,
    AuditModule,
    FilesModule,
    CryptoModule,
    MailModule,
    PdfModule,
    XlsxModule,
    HealthModule,
    MandateModule,

    // Domain modules
    OrganizationsModule,
    PermissionsModule,
    StudentsModule,
    MembershipsModule,
    DocumentsModule,
    AcTimelineModule,
    CotisantsModule,
    RostersModule,
    AcStructureModule,
    AcAccessModule,
    EcoleModule,
    BdeModule,
    ReimbursementProfilesModule,
    TreasuryModule,
    AssosClubsModule,
    ApplicationModule,
    NotificationsModule,
    EventsModule,
    PermanencesModule,
    PushModule,
    SubscriptionsModule,
    CarteModule,
    MemberCardModule,
    SettingsModule,
    AccountModule,
    VaultModule,
    InventoryModule,
  ],
})
export class AppModule {}
