import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { students } from "../entities/student.schema";
import { hasLiveIdentitySql } from "../entities/student-identity.schema";
import { studentDuplicateDismissals } from "../entities/student-duplicate-dismissal.schema";
import { scoreCandidates, type MatchableStudent, type MatchTier } from "./student-match";

/** One side of a suggested pair, with the context a human needs to judge it. */
export interface DuplicateSide {
  id: string;
  firstName: string;
  lastName: string;
  promotion: string | null;
  schoolEmail: string | null;
  personalEmail: string | null;
  phone: string | null;
  createdVia: string;
  createdAt: string;
}

export interface DuplicatePair {
  ghost: DuplicateSide;
  kept: DuplicateSide;
  tier: MatchTier;
  phoneMatches: boolean;
  phoneDiffers: boolean;
}

/**
 * The queue that drains the ghosts an import leaves behind.
 *
 * It exists because fusion no longer happens on its own. `match()` binds a
 * signing-in login by `user_id`, then `school_email`, then `matricule`, then
 * name, and the auto-claim passes `allowNameMatch: false`. School addresses are
 * gone, so a student who paid at the permanence and signs up afterwards matches
 * on nothing and gets a brand new row. Every unclaimed row from a paper import
 * therefore becomes a duplicate the day its owner joins.
 *
 * Suggestions are RECOMPUTED on every read rather than stored, so a student who
 * signed up an hour ago shows against their ghost immediately. That is also why
 * dismissals need a table of their own: without one, a pair a BDI has already
 * judged to be two different people would come back on every single read and the
 * queue would never reach zero.
 */
@Injectable()
export class StudentDuplicatesService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async list(): Promise<DuplicatePair[]> {
    const rows = await this.db
      .select({
        id: students.id,
        firstName: students.firstName,
        lastName: students.lastName,
        normalizedFullName: students.normalizedFullName,
        promotion: students.promotion,
        schoolEmail: students.schoolEmail,
        personalEmail: students.personalEmail,
        phone: students.phone,
        createdVia: students.createdVia,
        createdAt: students.createdAt,
        isClaimed: hasLiveIdentitySql,
      })
      .from(students)
      .where(isNull(students.archivedAt));

    // A ghost is a row nobody can sign in as, created by a desk or an import.
    // An ADMIN-created fiche is deliberately included: a BDI typing somebody in
    // by hand produces exactly the same duplicate.
    const ghosts = rows.filter(
      (r) => !r.isClaimed && ["IMPORT", "COTISATION", "ADMIN"].includes(r.createdVia),
    );
    if (ghosts.length === 0) return [];
    const claimed: MatchableStudent[] = rows.filter((r) => r.isClaimed);
    if (claimed.length === 0) return [];

    const dismissed = await this.dismissedKeys(ghosts.map((g) => g.id));

    const pairs: DuplicatePair[] = [];
    for (const ghost of ghosts) {
      const candidates = scoreCandidates(
        {
          firstName: ghost.firstName,
          lastName: ghost.lastName,
          promotion: ghost.promotion,
          phone: ghost.phone,
        },
        claimed,
      );
      for (const candidate of candidates) {
        if (dismissed.has(`${candidate.studentId}:${ghost.id}`)) continue;
        const kept = claimed.find((c) => c.id === candidate.studentId);
        if (!kept) continue;
        pairs.push({
          ghost: toSide(ghost),
          kept: toSide({ ...kept, createdVia: sideCreatedVia(rows, kept.id) }),
          tier: candidate.tier,
          phoneMatches: candidate.phoneMatches,
          phoneDiffers: candidate.phoneDiffers,
        });
      }
    }
    return pairs;
  }

  private async dismissedKeys(ghostIds: string[]): Promise<Set<string>> {
    if (ghostIds.length === 0) return new Set();
    const rows = await this.db
      .select({
        keptStudentId: studentDuplicateDismissals.keptStudentId,
        ghostStudentId: studentDuplicateDismissals.ghostStudentId,
      })
      .from(studentDuplicateDismissals)
      .where(inArray(studentDuplicateDismissals.ghostStudentId, ghostIds));
    return new Set(rows.map((r) => `${r.keptStudentId}:${r.ghostStudentId}`));
  }

  /** "These two are not the same person." */
  async dismiss(keptId: string, ghostId: string, actorId: string): Promise<void> {
    if (keptId === ghostId) {
      throw new BadRequestException("Une fiche ne peut pas être un doublon d'elle-même.");
    }
    const found = await this.db
      .select({ id: students.id })
      .from(students)
      .where(
        and(isNull(students.archivedAt), or(eq(students.id, keptId), eq(students.id, ghostId))),
      );
    if (found.length !== 2) throw new NotFoundException("Fiche introuvable.");

    await this.db
      .insert(studentDuplicateDismissals)
      .values({ keptStudentId: keptId, ghostStudentId: ghostId, dismissedBy: actorId })
      .onConflictDoNothing();
  }
}

function sideCreatedVia(rows: { id: string; createdVia: string }[], id: string): string {
  return rows.find((r) => r.id === id)?.createdVia ?? "AUTHENTIK_CLAIM";
}

function toSide(s: MatchableStudent & { createdVia: string }): DuplicateSide {
  return {
    id: s.id,
    firstName: s.firstName,
    lastName: s.lastName,
    promotion: s.promotion,
    schoolEmail: s.schoolEmail,
    personalEmail: s.personalEmail,
    phone: s.phone,
    createdVia: s.createdVia,
    createdAt: new Date(s.createdAt).toISOString(),
  };
}
