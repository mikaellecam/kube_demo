import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { MandateService } from "@common/mandate/mandate.service";
import { toIsoDate } from "@common/auth/charter-access";
import { OrgMembershipsService } from "@modules/memberships/services/org-memberships.service";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import { students } from "@modules/students/entities/student.schema";
import { AcMandatesService } from "@modules/organizations/services/ac-mandates.service";
import { acMemberRoles } from "../entities/ac-member-role.schema";
import { ALL_WRITE, AcAccessService } from "@modules/ac-access/services/ac-access.service";
import { AcStructureService } from "./ac-structure.service";
import { AcAlumniService } from "./ac-alumni.service";
import type { BureauSeatDto, PassationStateDto, RunPassationDto } from "../dto/ac-structure.dto";

interface OfficerChoice {
  membershipId?: string;
  name?: string;
}

interface BureauPlan {
  seats: { roleId: string; officerKind: "PRESIDENT" | "TREASURER" | null; membershipId?: string }[];
  president: OfficerChoice;
  treasurer: OfficerChoice;
}

export interface PassationResultDto {
  toMandateYear: string;
  carried: number;
  poleRolesCarried: number;
  alumni: number;
  bureauSeatsFilled: number;
  /**
   * Whether the incoming président now holds dashboard access.
   *
   * `false` means they have no app account yet, so the keys could not be handed
   * over and somebody still holding access has to do it from Effectif once they
   * sign up. Reported rather than swallowed: it is the difference between a
   * finished handover and an org that is about to find itself locked out.
   */
  presidentHasAccess: boolean;
}

/**
 * The passation: carrying an effectif from one mandate into the next.
 *
 * This is the handover itself, not a copy, and three decisions in it are
 * load-bearing.
 *
 * 1. THE TARGET YEAR COMES FROM `ac_mandates`, NEVER FROM THE CLOCK.
 *    `MandateService.currentAcMandate()` cuts A&C years over in August while
 *    the same file's header notes the teams actually change around mid-May. A
 *    May handover written into `currentAcMandate()` would merge onto its own
 *    source rows and do nothing.
 *
 * 2. BUREAU ROLES NEVER CARRY. Carrying them verbatim would put the outgoing
 *    président into the new mandate; the officer sync would then stamp
 *    `president_membership_id` with them, and /mon-organisation, the BDE's org
 *    detail page and the org chart would all name last year's président as this
 *    year's, with `hasUnlinkedOfficer` reading false so nothing looks wrong.
 *    Pôle roles do carry, silently: pôle membership is sticky and low stakes.
 *
 * 3. LEAVING IS NOT ARCHIVING. The outgoing `org_memberships` row stays live
 *    forever. Wiring the tick to `RostersService.archive` would empty the
 *    outgoing mandate's roster, so last year's chart would lose half the org and
 *    `MemberCardService` would drop the affiliation, with no unarchive anywhere.
 *
 * Every step is idempotent and they run in an order that survives an interrupted
 * request: the successor mandate row is created LAST, so until it exists the
 * outgoing mandate is still the org's latest and the batch is simply offered
 * again. Cross-service atomicity is deliberately not attempted, because it would
 * mean writing to three other modules' tables from here.
 *
 * WHO may run it is not checkable per person: an A&C dashboard authenticates as
 * one shared service account carrying a group and an `org_id`, with nobody
 * behind it. The audit log and a mandatory confirmation are the controls.
 */
@Injectable()
export class AcPassationService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly mandates: AcMandatesService,
    private readonly memberships: OrgMembershipsService,
    private readonly structure: AcStructureService,
    private readonly alumni: AcAlumniService,
    private readonly mandate: MandateService,
    private readonly access: AcAccessService,
  ) {}

  /**
   * Whether the batch is open, and between which two years.
   *
   * Keyed on the org's LATEST term rather than on any term whose handover date
   * has passed: every historical mandate satisfies `passation_date <= today`, so
   * the looser rule would unlock the batch on every past year the day the
   * feature ships.
   *
   * On the passation day itself the term is both "en cours" (`pickCurrent` is
   * inclusive) and carryable. That overlap is deliberate, so a bureau handing
   * over this morning can run the batch this afternoon.
   */
  async state(orgId: string): Promise<PassationStateDto> {
    const latest = await this.mandates.latestFor(orgId);
    const empty = {
      fromMandateYear: latest?.mandateYear ?? null,
      toMandateYear: null,
      passationDate: latest?.passationDate ?? null,
      alreadyCarriedAt: latest?.rosterCarriedAt ?? null,
    };
    if (!latest) {
      return { available: false, reason: "Enregistrez d'abord un mandat.", ...empty };
    }
    if (!latest.passationDate) {
      return {
        available: false,
        reason: `Renseignez la date de passation du mandat ${latest.mandateYear}.`,
        ...empty,
      };
    }
    if (latest.passationDate > toIsoDate(new Date())) {
      return {
        available: false,
        reason: `La passation est prévue le ${formatFr(latest.passationDate)}.`,
        ...empty,
      };
    }
    if (latest.rosterCarriedAt) {
      return {
        available: false,
        reason: `L'effectif a déjà été transmis le ${formatFr(toIsoDate(latest.rosterCarriedAt))}.`,
        ...empty,
      };
    }
    return {
      available: true,
      reason: null,
      fromMandateYear: latest.mandateYear,
      toMandateYear: successorYear(latest.mandateYear),
      passationDate: latest.passationDate,
      alreadyCarriedAt: null,
    };
  }

  async run(orgId: string, dto: RunPassationDto, userId: string): Promise<PassationResultDto> {
    const state = await this.state(orgId);
    if (!state.available || !state.fromMandateYear || !state.toMandateYear) {
      throw new BadRequestException(state.reason ?? "La passation n'est pas disponible.");
    }
    if (dto.toMandateYear !== state.toMandateYear) {
      throw new BadRequestException(
        `La passation porte sur le mandat ${state.toMandateYear}, pas ${dto.toMandateYear}.`,
      );
    }
    // Same check on the way OUT, and it is the one that matters: the ids in this
    // request were picked from the client's view of `fromMandateYear`, and if
    // that is not the year the batch is open on, none of them match the roster
    // being carried. Everyone would stay, nobody would become an alumnus, and
    // the batch would then re-lock on that silent result.
    if (dto.fromMandateYear !== state.fromMandateYear) {
      throw new BadRequestException(
        `La passation part du mandat ${state.fromMandateYear}, pas ${dto.fromMandateYear}. Reviens sur cette année dans le sélecteur.`,
      );
    }
    const from = state.fromMandateYear;
    const to = state.toMandateYear;
    this.mandate.parseMandate(to);

    const outgoing = await this.db
      .select({ id: orgMemberships.id, studentId: orgMemberships.studentId })
      .from(orgMemberships)
      .where(
        and(
          eq(orgMemberships.orgId, orgId),
          eq(orgMemberships.mandateYear, from),
          isNull(orgMemberships.archivedAt),
        ),
      );
    const leaving = new Set(dto.leavingMembershipIds);
    const staying = outgoing.filter((m) => !leaving.has(m.id));
    const byOutgoingId = new Map(outgoing.map((m) => [m.id, m.studentId]));

    // PHASE A, pure validation. Nothing is written until the WHOLE request is
    // known to be good, and that ordering is not a nicety: the steps below are
    // individually idempotent but not collectively atomic, so a refusal raised
    // halfway (a bureau seat handed to somebody who is leaving, a missing
    // trésorier) would leave part of the effectif already carried into a mandate
    // whose bureau was never filled.
    const plan = await this.planBureau(orgId, dto.bureau, new Set(staying.map((m) => m.id)));

    // Step 1. Roster rows for the stayers. Idempotent through the unique index.
    for (const member of staying) {
      await this.memberships
        .create({ studentId: member.studentId, orgId, mandateYear: to, createdBy: userId })
        .catch((err: unknown) => {
          // Already there from an earlier attempt, or from the mandate dialog
          // pre-creating the incoming officers. Both are fine.
          if ((err as { status?: number }).status !== 409) throw err;
        });
    }

    // Step 2. The old -> new membership map, rebuilt by SELECT rather than from
    // the insert's RETURNING. `onConflictDoNothing` returns only rows actually
    // inserted, so anybody already present would silently drop out of the map,
    // and that is exactly the président and the trésorier, whom the dashboard
    // pre-creates.
    const incoming = await this.db
      .select({ id: orgMemberships.id, studentId: orgMemberships.studentId })
      .from(orgMemberships)
      .where(
        and(
          eq(orgMemberships.orgId, orgId),
          eq(orgMemberships.mandateYear, to),
          isNull(orgMemberships.archivedAt),
        ),
      );
    const newIdByStudent = new Map(incoming.map((m) => [m.studentId, m.id]));

    // Step 3. Carry the PÔLE roles, and only those.
    const poleRolesCarried = await this.carryPoleRoles(
      orgId,
      to,
      staying,
      byOutgoingId,
      newIdByStudent,
      userId,
    );

    // Step 4. Fill the bureau of the new mandate, from the plan validated above.
    const bureau = await this.applyBureau(orgId, to, plan, byOutgoingId, newIdByStudent, userId);

    // Step 5. The leavers become alumni. Their outgoing membership stays live.
    for (const member of outgoing.filter((m) => leaving.has(m.id))) {
      await this.alumni.record({
        orgId,
        studentId: member.studentId,
        lastMandateYear: from,
        userId,
      });
    }

    // Step 6. Hand over the keys. The outgoing bureau's access follows its
    // members out (an alumnus is revoked in step 5, and the président usually
    // leaves in the same batch), so without this the org is carried into a
    // mandate nobody can act for, and only the BDE could repair it.
    const presidentHasAccess = await this.handOverAccess(orgId, bureau.president, userId);

    // Step 7. The successor term. Created last so an interrupted run leaves the
    // outgoing mandate as the latest and the batch simply reopens.
    await this.upsertSuccessorMandate(orgId, to, bureau.president, bureau.treasurer, userId);

    // Step 8. Re-lock.
    const outgoingMandate = await this.mandates.findByYear(orgId, from);
    if (outgoingMandate) await this.mandates.markRosterCarried(outgoingMandate.id);

    return {
      toMandateYear: to,
      carried: staying.length,
      poleRolesCarried,
      alumni: outgoing.length - staying.length,
      bureauSeatsFilled: bureau.filled,
      presidentHasAccess,
    };
  }

  /**
   * Give the incoming président dashboard access, if they can hold it.
   *
   * A président named by free text has no roster row and no account, so there is
   * nobody to grant to: that returns false and the caller says so. `grant` is
   * idempotent, so a président who already had access stays as they were.
   *
   * Write on every module, stored rather than left to the officer rule: until
   * the new term starts running, the outgoing bureau are still the officers,
   * and an incoming président holding no levels would see an empty space.
   */
  private async handOverAccess(
    orgId: string,
    president: OfficerChoice,
    userId: string,
  ): Promise<boolean> {
    if (!president.membershipId) return false;
    const membership = await this.memberships.findById(president.membershipId, orgId);
    try {
      await this.access.grant(orgId, membership.studentId, userId, "ORG", ALL_WRITE);
      return true;
    } catch {
      // The one expected failure is "no app account yet" (`hasLiveIdentity`).
      // The handover itself is done and must not be undone over it.
      return false;
    }
  }

  // ───────────────────────────────────────────────────────────
  // Internals
  // ───────────────────────────────────────────────────────────

  private async carryPoleRoles(
    orgId: string,
    to: string,
    staying: { id: string }[],
    byOutgoingId: Map<string, string>,
    newIdByStudent: Map<string, string>,
    userId: string,
  ): Promise<number> {
    if (staying.length === 0) return 0;
    const source = await this.db
      .select()
      .from(acMemberRoles)
      .where(
        and(
          eq(acMemberRoles.orgId, orgId),
          eq(acMemberRoles.scope, "POLE"),
          inArray(
            acMemberRoles.membershipId,
            staying.map((m) => m.id),
          ),
        ),
      );
    if (source.length === 0) return 0;
    const values = source.flatMap((row) => {
      const studentId = byOutgoingId.get(row.membershipId);
      const newId = studentId ? newIdByStudent.get(studentId) : undefined;
      if (!newId) return [];
      return [
        {
          membershipId: newId,
          orgId,
          mandateYear: to,
          roleId: row.roleId,
          scope: row.scope,
          poleId: row.poleId,
          officerKind: row.officerKind,
          createdBy: userId,
        },
      ];
    });
    if (values.length === 0) return 0;
    const inserted = await this.db
      .insert(acMemberRoles)
      .values(values)
      .onConflictDoNothing({
        target: [acMemberRoles.membershipId, acMemberRoles.roleId, acMemberRoles.poleId],
      })
      .returning({ id: acMemberRoles.id });
    return inserted.length;
  }

  /**
   * Resolve and check every bureau seat, writing nothing.
   *
   * Refuses here rather than mid-batch: a seat handed to somebody who is leaving
   * and a missing officer are both ordinary user mistakes, and neither may cost
   * a half-carried effectif.
   */
  private async planBureau(
    orgId: string,
    seats: BureauSeatDto[],
    stayingIds: Set<string>,
  ): Promise<BureauPlan> {
    const resolved: BureauPlan["seats"] = [];
    let president: OfficerChoice | null = null;
    let treasurer: OfficerChoice | null = null;

    for (const seat of seats) {
      const role = await this.structure.requireRole(orgId, seat.roleId);
      if (role.scope !== "BUREAU") {
        throw new BadRequestException(`"${role.name}" n'est pas un poste du bureau.`);
      }
      if (seat.membershipId && !stayingIds.has(seat.membershipId)) {
        const label = await this.nameOf(seat.membershipId);
        throw new BadRequestException(
          `${label ?? "Cette personne"} ne fait pas partie du nouvel effectif, elle ne peut pas prendre le poste de ${role.name}.`,
        );
      }
      resolved.push({
        roleId: role.id,
        officerKind: role.officerKind,
        membershipId: seat.membershipId,
      });
      if (role.officerKind === "PRESIDENT") {
        president = { membershipId: seat.membershipId, name: seat.name };
      } else if (role.officerKind === "TREASURER") {
        treasurer = { membershipId: seat.membershipId, name: seat.name };
      }
    }

    if (!president?.membershipId && !president?.name?.trim()) {
      throw new BadRequestException(
        "Indiquez le président du nouveau mandat, en le choisissant dans l'effectif ou en saisissant son nom.",
      );
    }
    if (!treasurer?.membershipId && !treasurer?.name?.trim()) {
      throw new BadRequestException(
        "Indiquez le trésorier du nouveau mandat, en le choisissant dans l'effectif ou en saisissant son nom.",
      );
    }
    return { seats: resolved, president, treasurer };
  }

  /** Write the validated plan. Idempotent, so an interrupted run replays. */
  private async applyBureau(
    orgId: string,
    to: string,
    plan: BureauPlan,
    byOutgoingId: Map<string, string>,
    newIdByStudent: Map<string, string>,
    userId: string,
  ): Promise<{ filled: number; president: OfficerChoice; treasurer: OfficerChoice }> {
    const president: OfficerChoice = { ...plan.president };
    const treasurer: OfficerChoice = { ...plan.treasurer };
    let filled = 0;

    for (const seat of plan.seats) {
      if (!seat.membershipId) continue;
      const studentId = byOutgoingId.get(seat.membershipId);
      const newMembershipId = studentId ? newIdByStudent.get(studentId) : undefined;
      if (!newMembershipId) continue;
      await this.db
        .insert(acMemberRoles)
        .values({
          membershipId: newMembershipId,
          orgId,
          mandateYear: to,
          roleId: seat.roleId,
          scope: "BUREAU",
          poleId: null,
          officerKind: seat.officerKind,
          createdBy: userId,
        })
        .onConflictDoNothing({
          target: [acMemberRoles.membershipId, acMemberRoles.roleId, acMemberRoles.poleId],
        });
      filled += 1;
      if (seat.officerKind === "PRESIDENT") president.membershipId = newMembershipId;
      if (seat.officerKind === "TREASURER") treasurer.membershipId = newMembershipId;
    }
    return { filled, president, treasurer };
  }

  /**
   * Create the successor term, or complete it if an interrupted run already
   * made one. Idempotent, which is what lets step 6 be replayed.
   */
  private async upsertSuccessorMandate(
    orgId: string,
    to: string,
    president: OfficerChoice,
    treasurer: OfficerChoice,
    userId: string,
  ): Promise<void> {
    const existing = await this.mandates.findByYear(orgId, to);
    const payload = {
      mandateYear: to,
      presidentMembershipId: president.membershipId,
      presidentName: president.name,
      treasurerMembershipId: treasurer.membershipId,
      treasurerName: treasurer.name,
    };
    if (existing) {
      await this.mandates.update(existing.id, payload, orgId, userId);
      return;
    }
    await this.mandates.create(orgId, payload, userId);
  }

  private async nameOf(membershipId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ firstName: students.firstName, lastName: students.lastName })
      .from(orgMemberships)
      .innerJoin(students, eq(students.id, orgMemberships.studentId))
      .where(eq(orgMemberships.id, membershipId))
      .limit(1);
    return row ? `${row.firstName} ${row.lastName}` : null;
  }
}

/** "2026-2027" -> "2027-2028". The DTO's regex has already run. */
export function successorYear(mandateYear: string): string {
  const [start, end] = mandateYear.split("-").map(Number);
  return `${start + 1}-${end + 1}`;
}

function formatFr(isoDate: string): string {
  const [y, m, d] = isoDate.split("-");
  return `${d}/${m}/${y}`;
}
