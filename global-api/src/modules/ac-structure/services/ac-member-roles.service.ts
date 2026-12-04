import { BadRequestException, ConflictException, Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { MandateService } from "@common/mandate/mandate.service";
import { OrgMembershipsService } from "@modules/memberships/services/org-memberships.service";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import { students } from "@modules/students/entities/student.schema";
import { hasLiveIdentitySql } from "@modules/students/entities/student-identity.schema";
import { toStudentSummary } from "@modules/students/dto/student.dto";
import { AcMandatesService } from "@modules/organizations/services/ac-mandates.service";
import { acMemberRoles } from "../entities/ac-member-role.schema";
import { AcStructureService } from "./ac-structure.service";
import type {
  AcAssignmentDto,
  AcChartDto,
  AcChartMemberDto,
  AssignRoleDto,
} from "../dto/ac-structure.dto";

/**
 * Who holds which role, and the org chart built from it.
 *
 * The CA is DERIVED here and never stored: it is every assignment whose role
 * carries `inCa`. A stored CA drifts the moment a role changes, the same reason
 * the charter status has no column.
 */
@Injectable()
export class AcMemberRolesService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly structure: AcStructureService,
    private readonly memberships: OrgMembershipsService,
    private readonly mandates: AcMandatesService,
    private readonly mandate: MandateService,
  ) {}

  // ───────────────────────────────────────────────────────────
  // Reads
  // ───────────────────────────────────────────────────────────

  /**
   * The whole chart for one mandate, in three queries.
   *
   * Returns the CATALOGUE alongside the holders, not a pre-grouped tree of
   * members. The client draws an empty slot only for the two mandatory posts,
   * but it still needs the whole catalogue: to offer every role when somebody is
   * given one, to resolve an archived role a past mandate holds, and to read
   * `inCa` for the CA highlight. A tree of members expresses none of those.
   */
  async chart(orgId: string, mandateYear: string | undefined): Promise<AcChartDto> {
    const year = mandateYear ?? (await this.defaultMandateYear(orgId));
    const rows = await this.db
      .select({
        membership: orgMemberships,
        student: students,
        studentIsClaimed: hasLiveIdentitySql,
      })
      .from(orgMemberships)
      .innerJoin(students, eq(students.id, orgMemberships.studentId))
      .where(
        and(
          eq(orgMemberships.orgId, orgId),
          eq(orgMemberships.mandateYear, year),
          isNull(orgMemberships.archivedAt),
        ),
      )
      .orderBy(asc(students.lastName), asc(students.firstName));

    const byMembership = await this.assignmentsByMembership(rows.map((r) => r.membership.id));
    const assignments = [...byMembership.values()].flat();
    const catalogue = await this.structure.catalogueForChart(
      orgId,
      [...new Set(assignments.map((a) => a.roleId))],
      [...new Set(assignments.map((a) => a.poleId).filter((v): v is string => v !== null))],
    );
    const current = await this.mandates.currentFor(orgId);

    const members: AcChartMemberDto[] = rows.map((r) => ({
      membershipId: r.membership.id,
      student: toStudentSummary(r.student, r.studentIsClaimed),
      note: r.membership.roleInOrg,
      assignments: byMembership.get(r.membership.id) ?? [],
    }));

    return {
      mandateYear: year,
      isCurrentMandate: current?.mandateYear === year,
      roles: catalogue.roles,
      poles: catalogue.poles,
      members,
    };
  }

  /** Assignments keyed by membership, for the chart and the roster list. */
  async assignmentsByMembership(membershipIds: string[]): Promise<Map<string, AcAssignmentDto[]>> {
    const out = new Map<string, AcAssignmentDto[]>();
    if (membershipIds.length === 0) return out;
    const rows = await this.db
      .select({
        id: acMemberRoles.id,
        membershipId: acMemberRoles.membershipId,
        roleId: acMemberRoles.roleId,
        poleId: acMemberRoles.poleId,
      })
      .from(acMemberRoles)
      .where(inArray(acMemberRoles.membershipId, membershipIds));
    for (const row of rows) {
      const list = out.get(row.membershipId) ?? [];
      list.push({ id: row.id, roleId: row.roleId, poleId: row.poleId });
      out.set(row.membershipId, list);
    }
    return out;
  }

  // ───────────────────────────────────────────────────────────
  // Writes
  // ───────────────────────────────────────────────────────────

  async assign(
    orgId: string,
    membershipId: string,
    dto: AssignRoleDto,
    userId: string,
  ): Promise<AcAssignmentDto> {
    const membership = await this.memberships.findById(membershipId, orgId);
    const role = await this.structure.requireRole(orgId, dto.roleId);

    if (role.scope === "POLE") {
      if (!dto.poleId) {
        throw new BadRequestException(`Choisissez le pôle dans lequel "${role.name}" s'applique.`);
      }
      await this.structure.requirePole(orgId, dto.poleId);
    } else if (dto.poleId) {
      throw new BadRequestException(
        `"${role.name}" est un rôle du bureau, il ne s'attache pas à un pôle.`,
      );
    }

    // The database refuses a second holder too (ac_member_roles_officer_uniq),
    // but a raw 23505 reads as a crash. Naming who holds it is what lets the
    // client offer to replace them.
    if (role.officerKind) await this.assertOfficerFree(orgId, membership.mandateYear, role.id);

    const [row] = await this.db
      .insert(acMemberRoles)
      .values({
        membershipId,
        orgId,
        mandateYear: membership.mandateYear,
        roleId: role.id,
        scope: role.scope,
        poleId: role.scope === "POLE" ? (dto.poleId ?? null) : null,
        // Copied off the role, never taken from the request: the composite FK
        // to ac_roles(id, officer_kind) refuses a false claim, and this is the
        // only insert path that fills it.
        officerKind: role.officerKind,
        createdBy: userId,
      })
      .onConflictDoNothing({
        target: [acMemberRoles.membershipId, acMemberRoles.roleId, acMemberRoles.poleId],
      })
      .returning();

    if (!row) {
      const existing = await this.findAssignment(orgId, membershipId, role.id, dto.poleId ?? null);
      if (existing) return existing;
      throw new ConflictException("Ce rôle est déjà attribué à cette personne.");
    }

    // NOT one transaction, and the plan said it should be. `syncOfficer` belongs
    // to AcMandatesService, this codebase never threads a Drizzle transaction
    // across services, and inlining the write here would put a second writer on
    // `ac_mandates`. The window is one statement wide and self-healing: the
    // assignment is the source of truth, the mandate column is the derived copy,
    // and re-attributing the rôle rewrites it.
    if (role.officerKind) {
      await this.mandates.syncOfficer(
        orgId,
        membership.mandateYear,
        role.officerKind,
        membershipId,
        null,
      );
    }
    return { id: row.id, roleId: row.roleId, poleId: row.poleId };
  }

  /**
   * Name this roster row président or trésorier for its own year, replacing
   * whoever held the seat. Used by the BDE bootstrap (modules/ac-access), which
   * names a président on an org whose chart may still be empty, or may still
   * carry the outgoing one.
   *
   * Goes through `assign`/`unassign` rather than writing the seat itself, so the
   * mandate column stays synced by the one code path that does it.
   */
  async setOfficer(
    orgId: string,
    membershipId: string,
    kind: "PRESIDENT" | "TREASURER",
    userId: string,
  ): Promise<void> {
    await this.structure.ensureDefaultRoles(orgId);
    const role = await this.structure.officerRole(orgId, kind);
    if (!role) return;
    const membership = await this.memberships.findById(membershipId, orgId);
    const held = await this.db
      .select({ id: acMemberRoles.id, membershipId: acMemberRoles.membershipId })
      .from(acMemberRoles)
      .where(
        and(
          eq(acMemberRoles.orgId, orgId),
          eq(acMemberRoles.mandateYear, membership.mandateYear),
          eq(acMemberRoles.roleId, role.id),
        ),
      );
    if (held.some((h) => h.membershipId === membershipId)) return;
    for (const h of held) await this.unassign(orgId, h.membershipId, h.id);
    await this.assign(orgId, membershipId, { roleId: role.id }, userId);
  }

  /**
   * Whether assigning this role changes who the officers are. Read by the
   * A&C-side controller to apply the officers-only rule (modules/ac-access)
   * to président/trésorier changes, and to nothing else on the chart.
   */
  async isOfficerRole(orgId: string, roleId: string): Promise<boolean> {
    const role = await this.structure.requireRole(orgId, roleId);
    return role.officerKind != null;
  }

  /** Same question for an existing assignment, before it is removed. */
  async isOfficerAssignment(orgId: string, assignmentId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ officerKind: acMemberRoles.officerKind })
      .from(acMemberRoles)
      .where(and(eq(acMemberRoles.id, assignmentId), eq(acMemberRoles.orgId, orgId)))
      .limit(1);
    return row?.officerKind != null;
  }

  async unassign(orgId: string, membershipId: string, assignmentId: string): Promise<void> {
    const [row] = await this.db
      .select()
      .from(acMemberRoles)
      .where(
        and(
          eq(acMemberRoles.id, assignmentId),
          eq(acMemberRoles.membershipId, membershipId),
          eq(acMemberRoles.orgId, orgId),
        ),
      )
      .limit(1);
    if (!row) return;

    await this.db.delete(acMemberRoles).where(eq(acMemberRoles.id, assignmentId));

    if (row.officerKind) {
      // Never leave the mandate with an empty officer: its own PATCH endpoint
      // would then refuse every subsequent edit. The name takes over from the
      // link.
      const label = await this.displayName(membershipId);
      await this.mandates.syncOfficer(orgId, row.mandateYear, row.officerKind, null, label);
    }
  }

  /** Every assignment of a membership, dropped when it is removed or carried. */
  async deleteForMemberships(membershipIds: string[]): Promise<void> {
    if (membershipIds.length === 0) return;
    await this.db.delete(acMemberRoles).where(inArray(acMemberRoles.membershipId, membershipIds));
  }

  /** True when this membership holds at least one role. Used by the mandate guard. */
  async countForMembership(membershipId: string): Promise<number> {
    const rows = await this.db
      .select({ id: acMemberRoles.id })
      .from(acMemberRoles)
      .where(eq(acMemberRoles.membershipId, membershipId));
    return rows.length;
  }

  // ───────────────────────────────────────────────────────────
  // Internals
  // ───────────────────────────────────────────────────────────

  /** Owned by AcMandatesService now, so the roster, the chart and the BDE board
   * cannot drift on which year a screen defaults to. */
  private defaultMandateYear(orgId: string): Promise<string> {
    return this.mandates.defaultYearFor(orgId);
  }

  private async assertOfficerFree(
    orgId: string,
    mandateYear: string,
    roleId: string,
  ): Promise<void> {
    const [held] = await this.db
      .select({
        membershipId: acMemberRoles.membershipId,
        firstName: students.firstName,
        lastName: students.lastName,
      })
      .from(acMemberRoles)
      .innerJoin(orgMemberships, eq(orgMemberships.id, acMemberRoles.membershipId))
      .innerJoin(students, eq(students.id, orgMemberships.studentId))
      .where(
        and(
          eq(acMemberRoles.orgId, orgId),
          eq(acMemberRoles.mandateYear, mandateYear),
          eq(acMemberRoles.roleId, roleId),
        ),
      )
      .limit(1);
    if (!held) return;
    throw new ConflictException(
      `${held.firstName} ${held.lastName} occupe déjà ce poste pour ${mandateYear}. Retirez-le-lui d'abord.`,
    );
  }

  private async findAssignment(
    orgId: string,
    membershipId: string,
    roleId: string,
    poleId: string | null,
  ): Promise<AcAssignmentDto | null> {
    const [row] = await this.db
      .select({ id: acMemberRoles.id, roleId: acMemberRoles.roleId, poleId: acMemberRoles.poleId })
      .from(acMemberRoles)
      .where(
        and(
          eq(acMemberRoles.orgId, orgId),
          eq(acMemberRoles.membershipId, membershipId),
          eq(acMemberRoles.roleId, roleId),
          poleId === null ? isNull(acMemberRoles.poleId) : eq(acMemberRoles.poleId, poleId),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  private async displayName(membershipId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ firstName: students.firstName, lastName: students.lastName })
      .from(orgMemberships)
      .innerJoin(students, eq(students.id, orgMemberships.studentId))
      .where(eq(orgMemberships.id, membershipId))
      .limit(1);
    return row ? `${row.firstName} ${row.lastName}` : null;
  }
}
