import { SetMetadata } from "@nestjs/common";

export const ALLOW_STUDENTS_KEY = "allow_students";

/**
 * Permit the STUDENTS Authentik group to reach this route.
 *
 * By default SessionGuard rejects students with 403 STUDENTS_NOT_ALLOWED — the
 * dashboard is BDE-only. The mobile app's student-facing endpoints opt in with
 * @AllowStudents(). Students still pass through SessionGuard (and GroupsGuard /
 * GrantGuard) like any other group; this only lifts the blanket student block.
 *
 * Usage: @AllowStudents()
 */
export const AllowStudents = () => SetMetadata(ALLOW_STUDENTS_KEY, true);
