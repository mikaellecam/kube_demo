import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { MandateService } from "@common/mandate/mandate.service";
import { AcMandatesService } from "@modules/organizations/services/ac-mandates.service";
import { OrgMembershipsService } from "@modules/memberships/services/org-memberships.service";
import {
  orgMemberships,
  type OrgMembership,
} from "@modules/memberships/entities/org-membership.schema";
import { students } from "@modules/students/entities/student.schema";
import { cotisants } from "@modules/cotisants/entities/cotisant.schema";
import { CotisantPaymentMethod } from "@modules/cotisants/dto/cotisant.dto";
import { toStudentSummary, type StudentSummary } from "@modules/students/dto/student.dto";
import { hasLiveIdentitySql } from "@modules/students/entities/student-identity.schema";
import { CreateOrgMemberDto, DuplicateMandateDto, UpdateOrgMemberDto } from "../dto/roster.dto";

export interface RosterRowDto {
  id: string;
  orgId: string;
  mandateYear: string;
  roleInOrg: string | null;
  createdAt: Date;
  archivedAt: Date | null;
  student: StudentSummary;
  cotisationStatus: {
    found: boolean;
    paidAt: Date | null;
    paymentMethod: CotisantPaymentMethod | null;
  };
}

@Injectable()
export class RostersService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly memberships: OrgMembershipsService,
    private readonly mandate: MandateService,
    private readonly mandates: AcMandatesService,
  ) {}

  /**
   * List members for an org + mandate, joining the student record and the
   * student's BDE cotisation for the corresponding BDE mandate. Default
   * `bdeMandateYear` is the same string as the A&C `mandateYear` (BDE and
   * A&C mandates align by string in the current period).
   */
  async list(
    orgId: string,
    mandateYear: string | undefined,
    bdeMandateYear: string | undefined,
  ): Promise<RosterRowDto[]> {
    // The org's own recorded term when the caller names no year. The clock is
    // three months out of step with A&C handovers (see `defaultYearFor`), and
    // this list is what the Effectif page opens on.
    const effectiveAcMandate = mandateYear ?? (await this.mandates.defaultYearFor(orgId));
    const effectiveBdeMandate = bdeMandateYear ?? mandateYear ?? this.mandate.currentBdeMandate();

    const rows = await this.db
      .select({
        membership: orgMemberships,
        student: students,
        studentIsClaimed: hasLiveIdentitySql,
        cotisationId: cotisants.id,
        paidAt: cotisants.paidAt,
        paymentMethod: cotisants.paymentMethod,
      })
      .from(orgMemberships)
      .innerJoin(students, eq(students.id, orgMemberships.studentId))
      .leftJoin(
        cotisants,
        and(
          eq(cotisants.studentId, orgMemberships.studentId),
          eq(cotisants.mandateYear, effectiveBdeMandate),
          isNull(cotisants.archivedAt),
        ),
      )
      .where(
        and(
          eq(orgMemberships.orgId, orgId),
          eq(orgMemberships.mandateYear, effectiveAcMandate),
          isNull(orgMemberships.archivedAt),
        ),
      )
      .orderBy(students.lastName, students.firstName);

    return rows.map((r) => ({
      id: r.membership.id,
      orgId: r.membership.orgId,
      mandateYear: r.membership.mandateYear,
      roleInOrg: r.membership.roleInOrg,
      createdAt: r.membership.createdAt,
      archivedAt: r.membership.archivedAt,
      student: toStudentSummary(r.student, r.studentIsClaimed),
      cotisationStatus: {
        found: r.cotisationId !== null,
        paidAt: r.paidAt,
        paymentMethod: r.paymentMethod as CotisantPaymentMethod | null,
      },
    }));
  }

  /**
   * Roster rows for a set of membership ids, INCLUDING archived ones.
   *
   * The missing `isNull(archivedAt)` is the whole point and must not be "fixed".
   * The caller is the attendance sheet: a member archived after an assembly was
   * held still attended it, and filtering them out here would drop them from the
   * sheet, shrink the electorate and silently change that assembly's quorum
   * ratio months later.
   */
  async listByIds(ids: string[]): Promise<RosterRowDto[]> {
    if (ids.length === 0) return [];
    const rows = await this.db
      .select({
        membership: orgMemberships,
        student: students,
        studentIsClaimed: hasLiveIdentitySql,
        cotisationId: cotisants.id,
        paidAt: cotisants.paidAt,
        paymentMethod: cotisants.paymentMethod,
      })
      .from(orgMemberships)
      .innerJoin(students, eq(students.id, orgMemberships.studentId))
      .leftJoin(
        cotisants,
        and(
          eq(cotisants.studentId, orgMemberships.studentId),
          eq(cotisants.mandateYear, orgMemberships.mandateYear),
          isNull(cotisants.archivedAt),
        ),
      )
      .where(inArray(orgMemberships.id, ids))
      .orderBy(students.lastName, students.firstName);

    return rows.map((r) => ({
      id: r.membership.id,
      orgId: r.membership.orgId,
      mandateYear: r.membership.mandateYear,
      roleInOrg: r.membership.roleInOrg,
      createdAt: r.membership.createdAt,
      archivedAt: r.membership.archivedAt,
      student: toStudentSummary(r.student, r.studentIsClaimed),
      cotisationStatus: {
        found: r.cotisationId !== null,
        paidAt: r.paidAt,
        paymentMethod: r.paymentMethod as CotisantPaymentMethod | null,
      },
    }));
  }

  async findById(id: string, scopeOrgId?: string): Promise<OrgMembership> {
    const [row] = await this.db
      .select()
      .from(orgMemberships)
      .where(eq(orgMemberships.id, id))
      .limit(1);
    if (!row) throw new NotFoundException(`Membre ${id} introuvable dans l'effectif`);
    if (scopeOrgId && row.orgId !== scopeOrgId) {
      throw new ForbiddenException("Cannot access members of another organization");
    }
    return row;
  }

  /**
   * Create a roster row. Link-only (V3.1 D1): the student must already exist.
   * Student records are created via the BDE dashboard or the mobile app only.
   */
  async create(orgId: string, dto: CreateOrgMemberDto, createdBy: string): Promise<RosterRowDto> {
    await this.assertOrgHasMandate(orgId);
    await this.assertLinkableStudent(dto.studentId);
    const membership = await this.memberships.create({
      studentId: dto.studentId,
      orgId,
      mandateYear: dto.mandateYear,
      roleInOrg: dto.roleInOrg ?? null,
      createdBy,
    });
    return this.findRosterRow(membership.id);
  }

  /**
   * Only membership fields are editable from the roster; student identity is
   * managed on the student record (BDE dashboard / mobile).
   */
  async update(id: string, dto: UpdateOrgMemberDto, scopeOrgId?: string): Promise<RosterRowDto> {
    await this.findById(id, scopeOrgId);
    if (dto.mandateYear !== undefined || dto.roleInOrg !== undefined) {
      await this.memberships.update(id, {
        roleInOrg: dto.roleInOrg,
        mandateYear: dto.mandateYear,
      });
    }
    return this.findRosterRow(id);
  }

  async archive(id: string, scopeOrgId?: string, actorId?: string): Promise<OrgMembership> {
    await this.findById(id, scopeOrgId);
    return this.memberships.archive(id, actorId ?? null);
  }

  async duplicateMandate(
    orgId: string,
    dto: DuplicateMandateDto,
    createdBy: string,
  ): Promise<{ created: number }> {
    return this.memberships.duplicateMandate(orgId, dto.fromMandate, dto.toMandate, createdBy);
  }

  // ───────────────────────────────────────────────────────────
  // Internals
  // ───────────────────────────────────────────────────────────

  /**
   * An organization must have recorded a term before anybody is filed under one.
   *
   * `org_memberships.mandate_year` is NOT NULL, so every member lands in SOME
   * year; without a recorded mandate the only source left is the clock, and the
   * clock is wrong for a quarter of the year. `currentAcMandate` rolls over in
   * August while A&C teams change around mid-May, so a bureau building its
   * rentrée roster in June or July files everybody under the term that has just
   * ended. Nothing surfaces the mistake, and undoing it means editing each
   * membership: `ac_member_roles` is keyed on (membershipId, orgId,
   * mandateYear), so the organigramme follows them into the wrong bucket.
   *
   * Not a lockout, which is the thing to check before adding a gate like this.
   * `presidentMembershipId` is nullable with a `presidentName` fallback,
   * deliberately, so an incoming bureau with nobody linked can still record its
   * term. Recording a mandate needs no roster, so the exit is never behind the
   * gate. The BDE has its own mandate admin for the same reason.
   *
   * Deliberately checks that ANY term exists, not that one exists for the year
   * being written: backfilling a member into a past term the org never recorded
   * is unusual but legitimate, and refusing it would be a second gate nobody
   * asked for.
   */
  private async assertOrgHasMandate(orgId: string): Promise<void> {
    if (await this.mandates.latestFor(orgId)) return;
    throw new ConflictException({
      code: "ORG_MANDATE_REQUIRED",
      message:
        "Enregistre d'abord le mandat en cours : c'est lui qui rattache chaque membre à une année.",
    });
  }

  private async assertLinkableStudent(studentId: string): Promise<void> {
    const [row] = await this.db
      .select({ id: students.id })
      .from(students)
      .where(and(eq(students.id, studentId), isNull(students.archivedAt)))
      .limit(1);
    if (!row) {
      throw new BadRequestException(
        "Aucun compte étudiant ne correspond — le compte doit d'abord être créé via le BDE (dashboard) ou l'application mobile.",
      );
    }
  }

  private async findRosterRow(membershipId: string): Promise<RosterRowDto> {
    const [row] = await this.db
      .select({
        membership: orgMemberships,
        student: students,
        studentIsClaimed: hasLiveIdentitySql,
        cotisationId: cotisants.id,
        paidAt: cotisants.paidAt,
        paymentMethod: cotisants.paymentMethod,
      })
      .from(orgMemberships)
      .innerJoin(students, eq(students.id, orgMemberships.studentId))
      .leftJoin(
        cotisants,
        and(
          eq(cotisants.studentId, orgMemberships.studentId),
          eq(cotisants.mandateYear, orgMemberships.mandateYear),
          isNull(cotisants.archivedAt),
        ),
      )
      .where(eq(orgMemberships.id, membershipId))
      .limit(1);
    if (!row) throw new NotFoundException(`Membre ${membershipId} introuvable dans l'effectif`);
    return {
      id: row.membership.id,
      orgId: row.membership.orgId,
      mandateYear: row.membership.mandateYear,
      roleInOrg: row.membership.roleInOrg,
      createdAt: row.membership.createdAt,
      archivedAt: row.membership.archivedAt,
      student: toStudentSummary(row.student, row.studentIsClaimed),
      cotisationStatus: {
        found: row.cotisationId !== null,
        paidAt: row.paidAt,
        paymentMethod: row.paymentMethod as CotisantPaymentMethod | null,
      },
    };
  }
}
