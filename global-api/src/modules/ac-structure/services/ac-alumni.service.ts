import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { toIsoDate } from "@common/auth/charter-access";
import { OrgMembershipsService } from "@modules/memberships/services/org-memberships.service";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import { students } from "@modules/students/entities/student.schema";
import { hasLiveIdentitySql } from "@modules/students/entities/student-identity.schema";
import { toStudentSummary } from "@modules/students/dto/student.dto";
import { StudentsService } from "@modules/students/services/students.service";
import {
  AC_ALUMNUS_RECORDED,
  type AcMembershipEndedPayload,
} from "@common/events/ac-membership.events";
import { acAlumni } from "../entities/ac-alumni.schema";
import type { AcAlumnusDto } from "../dto/ac-structure.dto";

export interface RecordAlumnusInput {
  orgId: string;
  studentId: string;
  lastMandateYear: string | null;
  note?: string | null;
  userId: string;
  at?: Date;
}

/**
 * People who were in the organization and left.
 *
 * Two rules are worth stating because both look like bugs otherwise:
 *
 * 1. Recording somebody as an alumnus does NOT archive their roster row.
 *    Leaving is a fact about the future, not a retraction of the past: the
 *    outgoing membership stays live forever so last year's org chart, the member
 *    card and every historical query keep working. Archiving is a separate,
 *    rarer verb for a row added by mistake.
 * 2. Coming back does NOT delete the alumni row either. Having left in 2026 stays
 *    true. The list is derived as "has a live row here AND holds no live
 *    membership in a mandate AFTER `lastMandateYear`", so a returning member
 *    simply drops off it and nothing is destroyed. Keying it on the org's
 *    current mandate instead hid everybody passed to alumni mid-mandate (their
 *    row in that mandate is live, by rule 1), so the action toasted success and
 *    changed nothing visible (GENERAL-85).
 */
@Injectable()
export class AcAlumniService {
  private readonly logger = new Logger(AcAlumniService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly memberships: OrgMembershipsService,
    private readonly students: StudentsService,
    private readonly events: EventEmitter2,
  ) {}

  async list(orgId: string): Promise<AcAlumnusDto[]> {
    // Mandate years are always YYYY-YYYY, so text order is chronological.
    const cameBack = sql`EXISTS (
      SELECT 1 FROM ${orgMemberships}
      WHERE ${orgMemberships.studentId} = ${acAlumni.studentId}
        AND ${orgMemberships.orgId} = ${acAlumni.orgId}
        AND ${orgMemberships.mandateYear} > ${acAlumni.lastMandateYear}
        AND ${orgMemberships.archivedAt} IS NULL
    )`;

    const rows = await this.db
      .select({
        alumnus: acAlumni,
        student: students,
        studentIsClaimed: hasLiveIdentitySql,
      })
      .from(acAlumni)
      .innerJoin(students, eq(students.id, acAlumni.studentId))
      .where(and(eq(acAlumni.orgId, orgId), isNull(acAlumni.deletedAt), sql`NOT ${cameBack}`))
      .orderBy(asc(students.lastName), asc(students.firstName));

    return rows.map((r) => ({
      id: r.alumnus.id,
      student: toStudentSummary(r.student, r.studentIsClaimed),
      since: r.alumnus.since,
      lastMandateYear: r.alumnus.lastMandateYear,
      note: r.alumnus.note,
    }));
  }

  /**
   * Upsert, never insert. Somebody who leaves, returns and leaves again moves
   * `lastMandateYear` on the row they already have; a second row would violate
   * the partial unique and 409 the whole passation batch.
   */
  async record(input: RecordAlumnusInput): Promise<{ id: string }> {
    const at = input.at ?? new Date();
    const [row] = await this.db
      .insert(acAlumni)
      .values({
        orgId: input.orgId,
        studentId: input.studentId,
        since: toIsoDate(at),
        lastMandateYear: input.lastMandateYear,
        note: input.note ?? null,
        recordedBy: input.userId,
      })
      .onConflictDoUpdate({
        target: [acAlumni.orgId, acAlumni.studentId],
        targetWhere: isNull(acAlumni.deletedAt),
        set: {
          since: toIsoDate(at),
          lastMandateYear: input.lastMandateYear,
          ...(input.note === undefined ? {} : { note: input.note }),
          recordedBy: input.userId,
          updatedAt: at,
        },
      })
      .returning({ id: acAlumni.id });
    // Leaving the org ends dashboard access (modules/ac-access). Awaited so it
    // has landed before the response; caught so it cannot undo the record.
    try {
      await this.events.emitAsync(AC_ALUMNUS_RECORDED, {
        orgId: input.orgId,
        studentId: input.studentId,
        userId: input.userId,
      } satisfies AcMembershipEndedPayload);
    } catch (err) {
      this.logger.error(`Access revocation for alumnus ${input.studentId} failed`, err);
    }
    return { id: row.id };
  }

  /** From the roster row, which is how the UI always calls it. */
  async recordFromMembership(
    orgId: string,
    membershipId: string,
    note: string | undefined,
    userId: string,
  ): Promise<{ id: string }> {
    const membership = await this.memberships.findById(membershipId, orgId);
    // Recording an alumnus revokes their dashboard access (modules/ac-access),
    // so doing it to yourself drops you out of the org mid-session and every
    // open page answers 403 (GENERAL-85). Same rule as AcAccessService.revoke on
    // the A&C side. The passation calls record() directly: leaving in the batch
    // is the designed hand-over.
    if ((await this.students.findIdByAuthUser(userId)) === membership.studentId) {
      throw new BadRequestException(
        "Tu ne peux pas te passer toi-même en alumni. Demande à un autre responsable de le faire.",
      );
    }
    return this.record({
      orgId,
      studentId: membership.studentId,
      lastMandateYear: membership.mandateYear,
      note: note ?? null,
      userId,
    });
  }

  /** Undo a mistake. Does not touch the roster: the membership was never removed. */
  async remove(orgId: string, id: string): Promise<{ id: string }> {
    const [row] = await this.db
      .select({ id: acAlumni.id })
      .from(acAlumni)
      .where(and(eq(acAlumni.id, id), eq(acAlumni.orgId, orgId), isNull(acAlumni.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Cet ancien membre est introuvable.");
    await this.db
      .update(acAlumni)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(acAlumni.id, id));
    return { id };
  }

  /** Student ids with a live alumni row, so org pushes skip them. */
  async alumniStudentIds(orgId: string): Promise<string[]> {
    const rows = await this.db
      .select({ studentId: acAlumni.studentId })
      .from(acAlumni)
      .where(and(eq(acAlumni.orgId, orgId), isNull(acAlumni.deletedAt)));
    return rows.map((r) => r.studentId);
  }

  /** GDPR: an alumni note is free text about an identified person. */
  async purgeForStudent(studentId: string, at: Date = new Date()): Promise<void> {
    await this.db
      .update(acAlumni)
      .set({ deletedAt: at, updatedAt: at, note: null })
      .where(and(eq(acAlumni.studentId, studentId), isNull(acAlumni.deletedAt)));
  }
}
