import { ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { orgMemberships, type OrgMembership } from "../entities/org-membership.schema";
import { students, type Student } from "@modules/students/entities/student.schema";
import { hasLiveIdentitySql } from "@modules/students/entities/student-identity.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { acMemberRoles } from "@modules/ac-structure/entities/ac-member-role.schema";
import { acRoles } from "@modules/ac-structure/entities/ac-role.schema";
import {
  ORG_MEMBERSHIP_ARCHIVED,
  type AcMembershipEndedPayload,
} from "@common/events/ac-membership.events";

/**
 * The membership's structured roles as one label, falling back to the free-text
 * `role_in_org` when it has none.
 *
 * A scalar subquery rather than a join, so a person holding three roles stays
 * one row. `deleted_at IS NULL` sits inside the subquery's own WHERE, which is
 * the join-side position: putting it in the OUTER where would drop the whole
 * membership the moment one of its roles was archived.
 */
const structuredRoleNamesSql = sql<string | null>`coalesce(
  (
    SELECT string_agg(${acRoles.name}, ', ' ORDER BY ${acRoles.sortOrder}, ${acRoles.name})
    FROM ${acMemberRoles}
    JOIN ${acRoles} ON ${acRoles.id} = ${acMemberRoles.roleId} AND ${acRoles.deletedAt} IS NULL
    WHERE ${acMemberRoles.membershipId} = ${orgMemberships.id}
  ),
  ${orgMemberships.roleInOrg}
)`;

/** One A&C affiliation of a student, for the member card. */
export interface StudentOrgMembership {
  orgId: string;
  name: string;
  slug: string;
  type: string;
  roleInOrg: string | null;
  mandateYear: string;
}

export interface CreateOrgMembershipInput {
  studentId: string;
  orgId: string;
  mandateYear: string;
  roleInOrg?: string | null;
  createdBy?: string | null;
}

export interface UpdateOrgMembershipInput {
  roleInOrg?: string | null;
  mandateYear?: string;
}

export interface OrgMembershipWithStudent extends OrgMembership {
  // `userId`/`claimedAt` used to be exposed raw here. Both are gone with the
  // move to `student_identities`; the dashboard only ever needed the boolean.
  student: Pick<
    Student,
    "id" | "firstName" | "lastName" | "schoolEmail" | "bdeEmail" | "filiereId" | "promotion"
  > & { isClaimed: boolean };
}

@Injectable()
export class OrgMembershipsService {
  private readonly logger = new Logger(OrgMembershipsService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly events: EventEmitter2,
  ) {}

  async create(input: CreateOrgMembershipInput): Promise<OrgMembership> {
    try {
      const [row] = await this.db
        .insert(orgMemberships)
        .values({
          studentId: input.studentId,
          orgId: input.orgId,
          mandateYear: input.mandateYear,
          roleInOrg: input.roleInOrg ?? null,
          createdBy: input.createdBy ?? null,
        })
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(
          "Cette personne fait déjà partie de l'effectif pour ce mandat.",
        );
      }
      throw err;
    }
  }

  async findById(id: string, scopeOrgId?: string): Promise<OrgMembership> {
    const [row] = await this.db
      .select()
      .from(orgMemberships)
      .where(eq(orgMemberships.id, id))
      .limit(1);
    if (!row) throw new NotFoundException(`Membership ${id} not found`);
    if (scopeOrgId && row.orgId !== scopeOrgId) {
      throw new ConflictException("Cannot access memberships of another organization");
    }
    return row;
  }

  /**
   * List memberships for an org + mandate with the student record joined in,
   * one query.
   */
  async listForOrg(
    orgId: string,
    mandateYear: string | undefined,
  ): Promise<OrgMembershipWithStudent[]> {
    const conditions = [eq(orgMemberships.orgId, orgId), isNull(orgMemberships.archivedAt)];
    if (mandateYear) conditions.push(eq(orgMemberships.mandateYear, mandateYear));
    const rows = await this.db
      .select({
        membership: orgMemberships,
        student: students,
        studentIsClaimed: hasLiveIdentitySql,
      })
      .from(orgMemberships)
      .innerJoin(students, eq(students.id, orgMemberships.studentId))
      .where(and(...conditions))
      .orderBy(asc(students.lastName), asc(students.firstName));
    return rows.map((r) => ({
      ...r.membership,
      student: {
        id: r.student.id,
        firstName: r.student.firstName,
        lastName: r.student.lastName,
        schoolEmail: r.student.schoolEmail,
        bdeEmail: r.student.bdeEmail,
        filiereId: r.student.filiereId,
        promotion: r.student.promotion,
        isClaimed: r.studentIsClaimed,
      },
    }));
  }

  /**
   * The A&C entities a student belongs to, for the member card. Only CLUB /
   * ASSOCIATION orgs (the UMBRELLA row = named BDE officer roles, excluded), on
   * active memberships of live orgs. Defaults to the current mandate; pass
   * `mandateYear = undefined` to list all-time affiliations.
   *
   * `roleInOrg` now prefers the STRUCTURED roles and falls back to the old free
   * text. Keeping the field name and shape is what let migration 0081 ship
   * without clearing `role_in_org`: the migration lands before the new API
   * container, and every installed mobile build renders this string on the
   * member-card scan screen, so blanking the column would have wiped the role of
   * exactly the people a BDE staffer most wants labelled at the door, with no
   * rollback short of a database restore.
   */
  async listForStudent(
    studentId: string,
    mandateYear: string | undefined,
  ): Promise<StudentOrgMembership[]> {
    const conditions = [
      eq(orgMemberships.studentId, studentId),
      isNull(orgMemberships.archivedAt),
      isNull(organizations.deletedAt),
      inArray(organizations.type, ["CLUB", "ASSOCIATION"]),
    ];
    if (mandateYear) conditions.push(eq(orgMemberships.mandateYear, mandateYear));
    const rows = await this.db
      .select({
        orgId: organizations.id,
        name: organizations.name,
        slug: organizations.slug,
        type: organizations.type,
        roleInOrg: structuredRoleNamesSql,
        mandateYear: orgMemberships.mandateYear,
      })
      .from(orgMemberships)
      .innerJoin(organizations, eq(organizations.id, orgMemberships.orgId))
      .where(and(...conditions))
      .orderBy(asc(organizations.name));
    return rows;
  }

  /**
   * Active member count per org for one mandate, batched.
   *
   * Deliberately does NOT join `students`: the A&C overview needs "how many",
   * never "who". Keeping the join out is what lets a cross-org READ endpoint
   * stay free of student PII.
   */
  async countByOrgForMandate(orgIds: string[], mandateYear: string): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (orgIds.length === 0) return map;
    const rows = await this.db
      .select({ orgId: orgMemberships.orgId, total: sql<number>`count(*)::int` })
      .from(orgMemberships)
      .where(
        and(
          inArray(orgMemberships.orgId, orgIds),
          eq(orgMemberships.mandateYear, mandateYear),
          isNull(orgMemberships.archivedAt),
        ),
      )
      .groupBy(orgMemberships.orgId);
    for (const row of rows) map.set(row.orgId, row.total);
    return map;
  }

  /**
   * Live members per org, each counted in ITS OWN year.
   *
   * The board used to count every org in the year the clock named, which is the
   * term that just ended for the three months between an A&C handover in May and
   * the calendar turning over in August. Orgs absent from `yearByOrg` are counted
   * in no year and simply do not appear in the result.
   */
  async countByOrgForYears(yearByOrg: Map<string, string>): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    const orgIds = [...yearByOrg.keys()];
    if (orgIds.length === 0) return map;
    const rows = await this.db
      .select({
        orgId: orgMemberships.orgId,
        mandateYear: orgMemberships.mandateYear,
        total: sql<number>`count(*)::int`,
      })
      .from(orgMemberships)
      .where(and(inArray(orgMemberships.orgId, orgIds), isNull(orgMemberships.archivedAt)))
      .groupBy(orgMemberships.orgId, orgMemberships.mandateYear);
    for (const row of rows) {
      if (yearByOrg.get(row.orgId) === row.mandateYear) map.set(row.orgId, row.total);
    }
    return map;
  }

  async update(id: string, dto: UpdateOrgMembershipInput): Promise<OrgMembership> {
    const patch: Partial<typeof orgMemberships.$inferInsert> = { updatedAt: new Date() };
    if (dto.roleInOrg !== undefined) patch.roleInOrg = dto.roleInOrg ?? null;
    if (dto.mandateYear !== undefined) patch.mandateYear = dto.mandateYear;
    try {
      const [row] = await this.db
        .update(orgMemberships)
        .set(patch)
        .where(eq(orgMemberships.id, id))
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(
          "Cette personne fait déjà partie de l'effectif pour ce mandat.",
        );
      }
      // Moving a membership to another year while it holds structured roles
      // would silently rewrite another mandate's org chart, and for an officer
      // role another mandate's président. `ac_member_roles`' composite foreign
      // key back to (id, org_id, mandate_year) refuses it; this turns the raw
      // 23503 into something the person reading it can act on.
      if (isForeignKeyViolation(err)) {
        throw new ConflictException(
          "Cette personne occupe des rôles dans ce mandat. Retirez-les avant de la changer de mandat.",
        );
      }
      throw err;
    }
  }

  async archive(id: string, actorId: string | null = null): Promise<OrgMembership> {
    const [row] = await this.db
      .update(orgMemberships)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(eq(orgMemberships.id, id))
      .returning();
    // Awaited so modules/ac-access has taken dashboard access away (when this
    // was the person's last row in the org) before the response goes out. The
    // catch keeps that from failing the roster edit itself, which already landed.
    if (row) {
      try {
        await this.events.emitAsync(ORG_MEMBERSHIP_ARCHIVED, {
          orgId: row.orgId,
          studentId: row.studentId,
          userId: actorId,
        } satisfies AcMembershipEndedPayload);
      } catch (err) {
        this.logger.error(`Access revocation after archiving membership ${id} failed`, err);
      }
    }
    return row;
  }

  /**
   * Copy every active membership from `fromMandate` to `toMandate` in the
   * same org, preserving `studentId` and `roleInOrg`. Idempotent: the
   * `(student, org, mandate)` unique index drops the duplicates.
   *
   * Since migration 0081 that index is PARTIAL on `archived_at`, which changes
   * one thing here. An archived row for the target mandate no longer suppresses
   * the copy, so somebody removed from next year's roster is silently re-added
   * on a re-run. The untargeted `onConflictDoNothing()` below stays correct
   * either way; a targeted `ON CONFLICT (a, b, c)` would have started erroring
   * with "no unique or exclusion constraint matching the ON CONFLICT
   * specification" the moment the index gained a predicate.
   *
   * This is the OLD bulk copy, kept for the BDE-side admin surface. The A&C's
   * own handover goes through AcPassationService, which carries roles, records
   * alumni and creates the successor term.
   */
  async duplicateMandate(
    orgId: string,
    fromMandate: string,
    toMandate: string,
    createdBy: string,
  ): Promise<{ created: number }> {
    if (fromMandate === toMandate) return { created: 0 };
    const source = await this.db
      .select()
      .from(orgMemberships)
      .where(
        and(
          eq(orgMemberships.orgId, orgId),
          eq(orgMemberships.mandateYear, fromMandate),
          isNull(orgMemberships.archivedAt),
        ),
      );
    if (source.length === 0) return { created: 0 };
    const inserted = await this.db
      .insert(orgMemberships)
      .values(
        source.map((m) => ({
          orgId,
          studentId: m.studentId,
          mandateYear: toMandate,
          roleInOrg: m.roleInOrg,
          createdBy,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: orgMemberships.id });
    return { created: inserted.length };
  }
}

function isForeignKeyViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "23503"
  );
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "23505"
  );
}
