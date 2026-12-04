import { SetMetadata } from "@nestjs/common";

export const REQUIRE_VERIFIED_STUDENT_KEY = "require_verified_student";

/**
 * This route INTERACTS, so a student reaching it must have proven their school
 * address (or still be inside their grace window).
 *
 * Read routes carry nothing: everything the BDE publishes stays readable to any
 * account. What this protects is the scarce and the identity-bearing — a
 * shotgun slot, the member card, notification preferences — from an account
 * nobody has tied to INSA.
 *
 * Applies ONLY to the STUDENTS group. BDE staff, BDI and A&C service accounts
 * are unaffected: they authenticate on a different surface entirely and have
 * never had a school address to prove.
 *
 * Like `@AllowGroups`, the guard behind this FAILS OPEN on a route that forgets
 * it. That is why `verified-student-coverage.spec.ts` enumerates every
 * student-reachable route and fails the build when one is neither decorated nor
 * listed as deliberately exempt. Do not add a student-facing write without
 * classifying it there.
 */
export const RequireVerifiedStudent = () => SetMetadata(REQUIRE_VERIFIED_STUDENT_KEY, true);
