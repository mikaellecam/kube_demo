import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { and, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { students } from "@modules/students/entities/student.schema";
import { studentIdentities } from "@modules/students/entities/student-identity.schema";
import { AuthGroup, type AuthenticatedUser } from "../types";
import { REQUIRE_VERIFIED_STUDENT_KEY } from "../decorators/require-verified-student.decorator";
import { canStudentInteract } from "../verified-student";

/**
 * Enforces `@RequireVerifiedStudent()`.
 *
 * Costs one query, and only on decorated routes reached by a student — a few
 * writes, not the hot path. Resolving the state in `SessionGuard` instead would
 * put it on every authenticated request to save it on a handful, and would put
 * a new failure mode inside sign-in, which is the one path that must never
 * break.
 */
@Injectable()
export class VerifiedStudentGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<boolean>(REQUIRE_VERIFIED_STUDENT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) return true;

    const { user } = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>();
    if (!user) return false;

    // Staff and service accounts never had a school address to prove. Checking
    // them would 403 the entire dashboard the moment someone put this decorator
    // on a route both surfaces share.
    if (user.group !== AuthGroup.STUDENTS) return true;

    const [row] = await this.db
      .select({
        schoolEmailVerifiedAt: students.schoolEmailVerifiedAt,
        accessGraceUntil: students.accessGraceUntil,
      })
      .from(studentIdentities)
      .innerJoin(students, eq(students.id, studentIdentities.studentId))
      .where(
        and(
          eq(studentIdentities.userId, user.sub),
          isNull(studentIdentities.revokedAt),
          isNull(students.archivedAt),
        ),
      )
      .limit(1);

    if (canStudentInteract(row)) return true;

    // A distinct code, not a generic 403: the app has to tell these two apart to
    // show "confirme ton adresse INSA" instead of a failure toast, and there is
    // nothing to leak here since the caller is being told about their own account.
    throw new ForbiddenException({
      code: "SCHOOL_EMAIL_NOT_VERIFIED",
      message:
        "Confirme ton adresse école pour utiliser cette fonctionnalité. Rendez-vous dans ton profil.",
    });
  }
}
