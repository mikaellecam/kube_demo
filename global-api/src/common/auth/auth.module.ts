import { Module, Global } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ServiceAccountsService } from "./service-accounts.service";
import { AccountFlagsService } from "./account-flags.service";
import { DATABASE_CONNECTION } from "@common/database/database.module";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "@common/database/schema";
import { AUTH_INSTANCE } from "./auth.tokens";
import { createAuth } from "./better-auth";
import { IpThrottlerGuard, UserThrottlerGuard } from "@common/throttler/throttling";
import { CsrfOriginGuard } from "./guards/csrf-origin.guard";
import { SessionGuard } from "./guards/session.guard";
import { GroupsGuard } from "./guards/groups.guard";
import { AcModuleGuard } from "./guards/ac-module.guard";
import { GrantGuard } from "./guards/grant.guard";
import { VerifiedStudentGuard } from "./guards/verified-student.guard";
import { CharterWriteBlockGuard } from "./guards/charter-write-block.guard";
import { MeController } from "./me.controller";
import { ImpersonationController } from "./impersonation.controller";
import { ActingOrgController } from "./acting-org.controller";
import { AdminUsersController } from "./admin-users.controller";
import { WellKnownController } from "./well-known.controller";
import { AuthCallbackController } from "./auth-callback.controller";
import { EnrollmentController } from "./enrollment.controller";
import { FilieresModule } from "@modules/ecole/filieres/filieres.module";

@Global()
@Module({
  imports: [FilieresModule],
  controllers: [
    MeController,
    ImpersonationController,
    ActingOrgController,
    AdminUsersController,
    WellKnownController,
    AuthCallbackController,
    EnrollmentController,
  ],
  providers: [
    ServiceAccountsService,
    AccountFlagsService,
    {
      provide: AUTH_INSTANCE,
      inject: [DATABASE_CONNECTION],
      useFactory: (db: NodePgDatabase<typeof schema>) => createAuth(db),
    },
    // APP_GUARDs run in registration order: reject forged cross-site writes,
    // shed floods by IP, authenticate, re-check the limit per user, authorize.
    //
    // The two throttler passes straddle SessionGuard deliberately. An IP pass
    // must come FIRST, because SessionGuard rejects unauthenticated requests
    // and anything registered after it would never see them — leaving the
    // session lookup itself, the expensive part, unprotected. A user pass must
    // come AFTER, because campus NAT puts the whole school on one address, so
    // an IP-keyed limit strict enough to matter would punish everyone for one
    // abuser. See common/throttler/throttling.ts.
    { provide: APP_GUARD, useClass: CsrfOriginGuard },
    { provide: APP_GUARD, useClass: IpThrottlerGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: UserThrottlerGuard },
    { provide: APP_GUARD, useClass: GroupsGuard },
    { provide: APP_GUARD, useClass: GrantGuard },
    // A person acting for an A&C, held to their per-module levels. After the
    // two above, so a request they reject never pays for the officer lookup.
    { provide: APP_GUARD, useClass: AcModuleGuard },
    // Last two: each only ever runs for one group on a narrow slice of routes,
    // so neither must pay for requests the guards above already rejected. They
    // gate disjoint populations (students vs A&C service accounts), so their
    // order relative to each other does not matter.
    { provide: APP_GUARD, useClass: VerifiedStudentGuard },
    { provide: APP_GUARD, useClass: CharterWriteBlockGuard },
  ],
  exports: [AUTH_INSTANCE, ServiceAccountsService, AccountFlagsService],
})
export class AuthModule {}
