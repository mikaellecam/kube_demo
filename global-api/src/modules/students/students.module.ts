import { Global, Module } from "@nestjs/common";
import { StudentResolverService } from "./services/student-resolver.service";
import { StudentsService } from "./services/students.service";
import { StudentDuplicatesService } from "./services/student-duplicates.service";
import { SchoolEmailVerificationService } from "./services/school-email-verification.service";
import { StudentsController } from "./controllers/students.controller";
import { FilieresModule } from "@modules/ecole/filieres/filieres.module";

/**
 * Students module — the identity anchor that every entry vector (cotisations,
 * A&C rosters, CSV import, Authentik first-signin) routes through.
 *
 * Marked @Global() so other modules (Cotisants, Rosters, SessionGuard) can
 * inject the resolver without importing this module everywhere.
 */
@Global()
@Module({
  imports: [FilieresModule],
  providers: [
    StudentDuplicatesService,
    StudentResolverService,
    StudentsService,
    SchoolEmailVerificationService,
  ],
  controllers: [StudentsController],
  // SchoolEmailVerificationService MUST stay exported: MeController lives in
  // common/auth and injects it. An unexported provider passes lint, tsc,
  // `nest build` and vitest, and only fails when Nest wires the graph at boot.
  exports: [
    StudentDuplicatesService,
    StudentResolverService,
    StudentsService,
    SchoolEmailVerificationService,
  ],
})
export class StudentsModule {}
