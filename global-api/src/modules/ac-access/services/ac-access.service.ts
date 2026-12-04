import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { readFile } from "node:fs/promises";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, max, ne } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import {
  AC_MODULES,
  AuthGroup,
  GrantLevel,
  isImpersonating,
  levelCovers,
  type AcLevels,
  type AcModuleKey,
  type AuthenticatedUser,
} from "@common/auth/types";
import { user as userTable } from "@common/auth/entities/user.schema";
import { FilesService } from "@common/files/files.service";
import { MailService } from "@common/mail/mail.service";
import { MandateService, type OrgMandateType } from "@common/mandate/mandate.service";
import {
  AC_ALUMNUS_RECORDED,
  ORG_MEMBERSHIP_ARCHIVED,
  type AcMembershipEndedPayload,
} from "@common/events/ac-membership.events";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { OFFICER_UNNAMED } from "@modules/organizations/dto/ac-mandate.dto";
import { AcMandatesService } from "@modules/organizations/services/ac-mandates.service";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import { OrgMembershipsService } from "@modules/memberships/services/org-memberships.service";
import { acMemberRoles } from "@modules/ac-structure/entities/ac-member-role.schema";
import { AcMemberRolesService } from "@modules/ac-structure/services/ac-member-roles.service";
import { students } from "@modules/students/entities/student.schema";
import {
  hasLiveIdentitySql,
  studentIdentities,
} from "@modules/students/entities/student-identity.schema";
import { StudentsService } from "@modules/students/services/students.service";
import { AppSubmissionsService } from "@modules/application/content/services/app-submissions.service";
import type { AcProfilePayload } from "@modules/application/content/entities/app-submission.schema";
import { toStudentSummary, type StudentSummary } from "@modules/students/dto/student.dto";
import { acAccess, type AcAccess } from "../entities/ac-access.schema";
import { presidentWelcomeMail, type AcLogo } from "./president-welcome-mail";

/** An org the caller may act for, as the dashboard's picker shows it. */
export interface AcOrgRef {
  id: string;
  name: string;
  type: string;
}

/** Write on every module: what an officer holds by role, and the président the BDE names. */
export const ALL_WRITE: AcLevels = {
  application: GrantLevel.WRITE,
  events: GrantLevel.WRITE,
  treasury: GrantLevel.WRITE,
  organisation: GrantLevel.WRITE,
  inventory: GrantLevel.WRITE,
};

/** Access to the space and nothing in it: where a person the officers add starts. */
export const NO_LEVELS: AcLevels = {
  application: null,
  events: null,
  treasury: null,
  organisation: null,
  inventory: null,
};

const levelColumns = (levels: AcLevels) => ({
  applicationLevel: levels.application,
  eventsLevel: levels.events,
  treasuryLevel: levels.treasury,
  organisationLevel: levels.organisation,
  inventoryLevel: levels.inventory,
});

const rowLevels = (
  row: Pick<
    AcAccess,
    "applicationLevel" | "eventsLevel" | "treasuryLevel" | "organisationLevel" | "inventoryLevel"
  >,
): AcLevels =>
  ({
    application: row.applicationLevel,
    events: row.eventsLevel,
    treasury: row.treasuryLevel,
    organisation: row.organisationLevel,
    inventory: row.inventoryLevel,
  }) as AcLevels;

export interface AcAccessMemberDto {
  student: StudentSummary;
  grantedVia: "INVITE" | "ORG" | "BDE";
  grantedAt: Date;
  grantedByName: string | null;
  /** What this person may do per module, as it applies (an officer's role included). */
  levels: AcLevels;
  /**
   * True when the levels come from being président(e) or trésorier(e) rather
   * than from what somebody set. The UI shows them at write and disabled: the
   * rights follow the role, so a passation moves them.
   */
  viaRole: boolean;
}

export interface AcAccessListDto {
  members: AcAccessMemberDto[];
  /** Whether the CALLER may grant and revoke (decision: officers only). */
  canManage: boolean;
  /**
   * Whether a président or trésorier is linked to a roster row, in the
   * organigramme or on the term. False = bootstrap mode, where anyone with
   * access may manage.
   */
  officersLinked: boolean;
}

export interface AddedPresidentDto {
  id: string;
  orgId: string;
  /** The term they are now président of, opened here when there was none. */
  mandateYear: string;
  /** False when the notification mail could not go out. The access is granted anyway. */
  mailSent: boolean;
}

/**
 * Per-person dashboard access for A&Cs. See `ac_access` for the model.
 *
 * Exported globally: SessionGuard asks `canActFor` on every acting request, and
 * the auth controllers (MeController, ActingOrgController) read and redeem.
 */
@Injectable()
export class AcAccessService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly students: StudentsService,
    private readonly mandates: AcMandatesService,
    private readonly mail: MailService,
    private readonly files: FilesService,
    private readonly submissions: AppSubmissionsService,
    private readonly memberships: OrgMembershipsService,
    private readonly roles: AcMemberRolesService,
    private readonly mandate: MandateService,
  ) {}

  // ───────────────────────────────────────────────────────────
  // Resolution (SessionGuard, /api/me)
  // ───────────────────────────────────────────────────────────

  /**
   * Whether this login may act for this org right now.
   *
   * Resolved through the PERSON: any live login of theirs works, and archiving
   * the fiche (which revokes its identities) or revoking the access row both
   * make this false on the very next request, with no session cleanup.
   */
  async canActFor(userId: string, orgId: string): Promise<boolean> {
    return (await this.levelsFor(userId, orgId)) !== null;
  }

  /**
   * The levels this login's person holds on their live access row for the org,
   * or null when they hold no access at all. SessionGuard's one query per
   * acting request: it both admits the person and hands the module gate what it
   * needs, so a request within the person's levels costs nothing more.
   */
  async levelsFor(userId: string, orgId: string): Promise<AcLevels | null> {
    const personId = await this.students.findIdByAuthUser(userId);
    if (!personId) return null;
    const [row] = await this.db
      .select({
        applicationLevel: acAccess.applicationLevel,
        eventsLevel: acAccess.eventsLevel,
        treasuryLevel: acAccess.treasuryLevel,
        organisationLevel: acAccess.organisationLevel,
        inventoryLevel: acAccess.inventoryLevel,
      })
      .from(acAccess)
      .innerJoin(organizations, eq(organizations.id, acAccess.orgId))
      .where(
        and(
          eq(acAccess.orgId, orgId),
          eq(acAccess.studentId, personId),
          isNull(acAccess.revokedAt),
          ...this.actableOrg(),
        ),
      )
      .limit(1);
    return row ? rowLevels(row) : null;
  }

  /**
   * May this request use this module of its org at this level?
   *
   * Only a PERSON acting for an org is ever narrowed, since `acLevels` is set
   * for nobody else: the legacy shared login and an impersonating BDI keep
   * what their group and org scoping give them, as before GENERAL-108.
   *
   * The président(e) and trésorier(e) hold write everywhere by virtue of the
   * role, computed live rather than stamped on the row. A passation therefore
   * moves it with the role: a backfill would have covered today's officers and
   * left next year's bureau locked out of its own space on the day it took
   * over. The stored level answers first, so the officer lookup only runs when
   * it falls short.
   */
  async allows(user: AuthenticatedUser, module: AcModuleKey, level: GrantLevel): Promise<boolean> {
    if (!user.acLevels) return true;
    if (levelCovers(user.acLevels[module], level)) return true;
    return !!user.orgId && (await this.isOfficerOf(user.sub, user.orgId));
  }

  /**
   * May this request act on the org's MONEY at this level?
   *
   * Unlike `allows`, a session that is not a person is refused: the legacy
   * shared login and impersonation never held the old treasury toggle either,
   * and GENERAL-108 was not the place to widen who reads the books. Callers that
   * admit them (the bureau tier, the shared login's own NDF scope) say so first.
   */
  async canAccessTreasury(
    user: AuthenticatedUser,
    level: GrantLevel = GrantLevel.READ,
  ): Promise<boolean> {
    return !!user.acLevels && (await this.allows(user, "treasury", level));
  }

  /**
   * What the dashboard should show this person: write everywhere for an
   * officer, their stored levels otherwise. Null for any session that is not a
   * person acting for an org.
   */
  async effectiveLevels(user: AuthenticatedUser): Promise<AcLevels | null> {
    if (!user.acLevels || !user.orgId) return null;
    if (AC_MODULES.every((m) => user.acLevels?.[m] === GrantLevel.WRITE)) return user.acLevels;
    return (await this.isOfficerOf(user.sub, user.orgId)) ? ALL_WRITE : user.acLevels;
  }

  /**
   * Set what a person may do in each module. Officers only, enforced by the
   * caller through `assertManager`, exactly as grant and revoke are.
   *
   * Requires a live access row: levels narrow dashboard access, they are never
   * a way around it. Granting them to somebody who cannot reach the dashboard
   * at all would be a row nothing reads.
   */
  async setLevels(
    orgId: string,
    studentId: string,
    levels: AcLevels,
  ): Promise<{ id: string; orgId: string } & AcLevels> {
    // Refusing rather than writing a value nothing reads: an officer holds
    // write everywhere by role, so lowering the stored levels would leave them
    // and the effective answer disagreeing, and the next person to read the row
    // would draw the wrong conclusion from it.
    if (
      AC_MODULES.some((m) => levels[m] !== GrantLevel.WRITE) &&
      (await this.isOfficer(studentId, await this.officerMembershipIds(orgId)))
    ) {
      throw new BadRequestException(
        "Le président ou la présidente et le trésorier ou la trésorière ont tous les droits de par leur rôle. Retire-lui d'abord le rôle.",
      );
    }
    const [row] = await this.db
      .update(acAccess)
      .set(levelColumns(levels))
      .where(
        and(
          eq(acAccess.orgId, orgId),
          eq(acAccess.studentId, studentId),
          isNull(acAccess.revokedAt),
        ),
      )
      .returning({ id: acAccess.id });
    if (!row) {
      throw new BadRequestException(
        "Cette personne n'a pas accès au tableau de bord de l'organisation.",
      );
    }
    // `id` is the PERSON, so the audit row names who the change was about.
    return { id: studentId, orgId, ...levels };
  }

  /** The orgs this login's person may act for, for the dashboard's picker. */
  async orgsFor(userId: string): Promise<(AcOrgRef & { logoUrl: string | null })[]> {
    const personId = await this.students.findIdByAuthUser(userId);
    if (!personId) return [];
    const orgs = await this.db
      .select({
        id: organizations.id,
        name: organizations.name,
        type: organizations.type,
      })
      .from(acAccess)
      .innerJoin(organizations, eq(organizations.id, acAccess.orgId))
      .where(
        and(eq(acAccess.studentId, personId), isNull(acAccess.revokedAt), ...this.actableOrg()),
      )
      .orderBy(asc(organizations.name));
    // The logo the app shows: the latest APPROVED fiche, never a pending draft.
    const profiles = await this.submissions.getLiveAcProfiles(orgs.map((o) => o.id));
    return orgs.map((o) => ({ ...o, logoUrl: profiles.get(o.id)?.logoUrl ?? null }));
  }

  /** People with live access per org, batched for the BDE overview. */
  async countByOrg(orgIds: string[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (orgIds.length === 0) return map;
    const rows = await this.db
      .select({ orgId: acAccess.orgId, n: count() })
      .from(acAccess)
      .where(and(inArray(acAccess.orgId, orgIds), isNull(acAccess.revokedAt)))
      .groupBy(acAccess.orgId);
    for (const r of rows) map.set(r.orgId, r.n);
    return map;
  }

  // ───────────────────────────────────────────────────────────
  // Management
  // ───────────────────────────────────────────────────────────

  /** Who has access to this org. `viewer` is set for the A&C side only. */
  async listForOrg(orgId: string, viewer?: AuthenticatedUser): Promise<AcAccessListDto> {
    const grantor = alias(userTable, "grantor");
    const [rows, officers] = await Promise.all([
      this.db
        .select({
          access: acAccess,
          student: students,
          studentIsClaimed: hasLiveIdentitySql,
          grantedByName: grantor.name,
        })
        .from(acAccess)
        .innerJoin(students, eq(students.id, acAccess.studentId))
        .leftJoin(grantor, eq(grantor.id, acAccess.grantedBy))
        .where(and(eq(acAccess.orgId, orgId), isNull(acAccess.revokedAt)))
        .orderBy(asc(students.lastName), asc(students.firstName)),
      this.officerMembershipIds(orgId),
    ]);

    // `officers` is membership ids; the rows are keyed by person. One query
    // resolves the officers to people so the map below is a set lookup rather
    // than a query per member.
    const officerStudentIds = new Set(
      officers.length === 0
        ? []
        : (
            await this.db
              .select({ studentId: orgMemberships.studentId })
              .from(orgMemberships)
              .where(and(inArray(orgMemberships.id, officers), isNull(orgMemberships.archivedAt)))
          ).map((m) => m.studentId),
    );

    return {
      members: rows.map((r) => ({
        student: toStudentSummary(r.student, r.studentIsClaimed),
        grantedVia: r.access.grantedVia,
        grantedAt: r.access.createdAt,
        grantedByName: r.grantedByName,
        // Officers cannot be lowered: the rights come from the role, so they are
        // shown at write and disabled rather than at write and a lie.
        levels: officerStudentIds.has(r.student.id) ? ALL_WRITE : rowLevels(r.access),
        viaRole: officerStudentIds.has(r.student.id),
      })),
      canManage: viewer ? await this.mayManage(viewer, orgId, officers) : true,
      officersLinked: officers.length > 0,
    };
  }

  /**
   * Give a person access. Idempotent: granting someone who already has it is a
   * no-op rather than a 409, so a double click is harmless.
   *
   * `via: "ORG"` is the A&C's own toggle, which is limited to people on its
   * roster. The BDE side (`"BDE"`) may name anyone, since bootstrapping an org
   * whose roster is still empty is exactly what it is for.
   *
   * `levels` default to none: the officers decide each module explicitly, with
   * nothing pre-selected (decided 2026-10-05). An existing row keeps its own,
   * since this stays a no-op for somebody who already has access.
   */
  async grant(
    orgId: string,
    studentId: string,
    actorId: string,
    via: "ORG" | "BDE",
    levels: AcLevels = NO_LEVELS,
  ): Promise<{ id: string; orgId: string }> {
    await this.requireActableOrg(orgId);
    if (!(await this.students.hasLiveIdentity(studentId))) {
      throw new BadRequestException(
        "Cette personne n'a pas encore de compte dans l'application BDE. Elle doit d'abord s'y inscrire.",
      );
    }
    if (via === "ORG" && !(await this.hasLiveMembership(orgId, studentId))) {
      throw new BadRequestException("Ajoute d'abord cette personne à ton effectif.");
    }
    await this.db
      .insert(acAccess)
      .values({ orgId, studentId, grantedVia: via, grantedBy: actorId, ...levelColumns(levels) })
      .onConflictDoNothing();
    // `id` is the PERSON, so the audit row names who was given access.
    return { id: studentId, orgId };
  }

  /**
   * Take a person's access away. The A&C side passes `keepOne` so an org cannot
   * lock itself out; the BDE side can always repair, so it may remove the last.
   *
   * The A&C side also cannot revoke ITSELF. Only officers reach this, and an
   * officer dropping their own access takes the org's management with them: the
   * seat stays in the organigramme, so `mayManage` keeps answering "an officer
   * exists" while the only person it names can no longer log in for the org.
   */
  async revoke(
    orgId: string,
    studentId: string,
    actorId: string,
    opts: { keepOne: boolean },
  ): Promise<{ id: string; orgId: string }> {
    if (opts.keepOne) {
      if ((await this.students.findIdByAuthUser(actorId)) === studentId) {
        throw new BadRequestException(
          "Tu ne peux pas retirer ton propre accès. Demande à un autre responsable de le faire.",
        );
      }
      const [{ others }] = await this.db
        .select({ others: count() })
        .from(acAccess)
        .where(
          and(
            eq(acAccess.orgId, orgId),
            ne(acAccess.studentId, studentId),
            isNull(acAccess.revokedAt),
          ),
        );
      if (others === 0) {
        throw new BadRequestException(
          "Il doit rester au moins une personne avec l'accès. Donne l'accès à quelqu'un d'autre d'abord.",
        );
      }
    }
    const revoked = await this.db
      .update(acAccess)
      .set({ revokedAt: new Date(), revokedBy: actorId })
      .where(
        and(
          eq(acAccess.orgId, orgId),
          eq(acAccess.studentId, studentId),
          isNull(acAccess.revokedAt),
        ),
      )
      .returning({ id: acAccess.id });
    if (revoked.length === 0) throw new NotFoundException("Cette personne n'a pas d'accès.");
    return { id: studentId, orgId };
  }

  /**
   * The officers-only rule, for every A&C-side write that changes who has
   * access or who the officers are. Without the second half a member could make
   * themselves président in one click and then manage access.
   *
   * Only a person acting for the org is ever refused. BDE-side routes are
   * guarded by their grant, an impersonating BDI is repairing, and a role
   * account is the org's own credential.
   */
  async assertManager(user: AuthenticatedUser, orgId: string): Promise<void> {
    if (await this.mayManage(user, orgId)) return;
    throw new ForbiddenException({
      code: "AC_OFFICERS_ONLY",
      message:
        "Seuls le président et le trésorier de l'organisation peuvent gérer les accès et le bureau.",
    });
  }

  // ───────────────────────────────────────────────────────────
  // Bootstrap: the BDE names the président
  // ───────────────────────────────────────────────────────────

  /**
   * The one way the BDE opens an org's space: name its président by the e-mail
   * of their app account. They get access with write on every module, and a mail.
   *
   * No term is needed. With one running, the président is also put on that
   * year's roster and written onto the term. Without one, they are the only
   * person with access, so the bootstrap rule in `mayManage` makes them the
   * manager, and they record the term, treasurer and organigramme themselves.
   * The levels are stored explicitly for that reason: until a term names them,
   * `isOfficer` cannot grant them by role.
   */
  async addPresident(
    orgId: string,
    studentId: string,
    actorId: string,
  ): Promise<AddedPresidentDto> {
    const org = await this.requireActableOrg(orgId);
    const address = await this.accountEmail(studentId);
    if (!address) {
      throw new BadRequestException(
        "Cette personne n'a pas encore de compte dans l'application BDE. Elle doit d'abord s'y inscrire.",
      );
    }

    const [inserted] = await this.db
      .insert(acAccess)
      .values({
        orgId,
        studentId,
        grantedVia: "BDE",
        grantedBy: actorId,
        ...levelColumns(ALL_WRITE),
      })
      .onConflictDoNothing()
      .returning({ id: acAccess.id });
    if (!inserted) {
      await this.db
        .update(acAccess)
        .set(levelColumns(ALL_WRITE))
        .where(
          and(
            eq(acAccess.orgId, orgId),
            eq(acAccess.studentId, studentId),
            isNull(acAccess.revokedAt),
          ),
        );
    }

    // The term first, because a roster row belongs to a year. With none
    // recorded, the A&C calendar's current year is the one being started: the
    // BDE is naming the président of the team taking over now.
    const term = await this.mandates.currentFor(orgId);
    const mandateYear = term?.mandateYear ?? this.mandate.currentForOrg(org.type as OrgMandateType);
    const membershipId = await this.membershipFor(orgId, studentId, mandateYear, actorId);
    // `currentFor` answers "a term still RUNNING", which is null as soon as the
    // last recorded handover date has passed. A row for this year can exist all
    // the same, and `ac_mandates_org_year_uniq` refuses a second one, so the
    // create is guarded on the YEAR, the same predicate that index uses. Without
    // this, naming a président for an org whose passation is already recorded
    // threw on the insert with the access and the roster row already written,
    // and every retry threw again.
    const recorded = term ?? (await this.mandates.findByYear(orgId, mandateYear));
    if (!recorded) {
      // The trésorier is the président's to name, and a mandate may not be left
      // with an empty officer or its own PATCH refuses every later edit. The
      // placeholder is the same one `syncOfficer` writes when a rôle is removed.
      await this.mandates.create(
        orgId,
        { mandateYear, presidentMembershipId: membershipId, treasurerName: OFFICER_UNNAMED },
        actorId,
      );
    }
    // The organigramme seat, not just the mandate column: the Effectif tab draws
    // its président slot from the chart, and `officerMembershipIds` reads it
    // first. `setOfficer` syncs the mandate column on its way through.
    await this.roles.setOfficer(orgId, membershipId, "PRESIDENT", actorId);

    let mailSent = true;
    try {
      await this.mail.send({
        to: address,
        ...presidentWelcomeMail({
          orgName: org.name,
          mandateYear,
          dashboardUrl: this.frontendUrl(),
          acLogo: await this.acLogo(orgId),
        }),
      });
    } catch {
      mailSent = false;
    }
    // `id` is the PERSON, so the audit row names who was made président.
    return { id: studentId, orgId, mandateYear, mailSent };
  }

  /** The address of one of this person's live logins, which is where they sign in. */
  private async accountEmail(studentId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ email: userTable.email })
      .from(studentIdentities)
      .innerJoin(userTable, eq(userTable.id, studentIdentities.userId))
      .where(and(eq(studentIdentities.studentId, studentId), isNull(studentIdentities.revokedAt)))
      .orderBy(desc(studentIdentities.createdAt))
      .limit(1);
    return row?.email ?? null;
  }

  private async membershipFor(
    orgId: string,
    studentId: string,
    mandateYear: string,
    actorId: string,
  ): Promise<string> {
    const [existing] = await this.db
      .select({ id: orgMemberships.id })
      .from(orgMemberships)
      .where(
        and(
          eq(orgMemberships.orgId, orgId),
          eq(orgMemberships.studentId, studentId),
          eq(orgMemberships.mandateYear, mandateYear),
          isNull(orgMemberships.archivedAt),
        ),
      )
      .limit(1);
    if (existing) return existing.id;
    const created = await this.memberships.create({
      orgId,
      studentId,
      mandateYear,
      createdBy: actorId,
    });
    return created.id;
  }

  // ───────────────────────────────────────────────────────────
  // Someone left the org
  // ───────────────────────────────────────────────────────────

  @OnEvent(ORG_MEMBERSHIP_ARCHIVED)
  async onMembershipArchived(payload: AcMembershipEndedPayload): Promise<void> {
    // Only once their LAST live row in this org is gone: removing somebody from
    // last year's roster must not cut the access they hold as this year's member.
    if (await this.hasLiveMembership(payload.orgId, payload.studentId)) return;
    await this.revokeQuietly(payload);
  }

  @OnEvent(AC_ALUMNUS_RECORDED)
  async onAlumnusRecorded(payload: AcMembershipEndedPayload): Promise<void> {
    await this.revokeQuietly(payload);
  }

  // ───────────────────────────────────────────────────────────
  // Internals
  // ───────────────────────────────────────────────────────────

  /** An org you can act for: live, not archived, and never the BDE itself. */
  private actableOrg() {
    return [
      isNull(organizations.deletedAt),
      eq(organizations.status, "ACTIVE"),
      inArray(organizations.type, ["CLUB", "ASSOCIATION"]),
    ];
  }

  private async requireActableOrg(orgId: string) {
    const [org] = await this.db
      .select({
        id: organizations.id,
        name: organizations.name,
        type: organizations.type,
        contactEmail: organizations.contactEmail,
      })
      .from(organizations)
      .where(and(eq(organizations.id, orgId), ...this.actableOrg()))
      .limit(1);
    if (!org) {
      throw new BadRequestException("Cette organisation n'a pas d'espace sur le dashboard.");
    }
    return org;
  }

  private async hasLiveMembership(orgId: string, studentId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: orgMemberships.id })
      .from(orgMemberships)
      .where(
        and(
          eq(orgMemberships.orgId, orgId),
          eq(orgMemberships.studentId, studentId),
          isNull(orgMemberships.archivedAt),
        ),
      )
      .limit(1);
    return !!row;
  }

  /**
   * Roster rows of the org's président and trésorier.
   *
   * Read from the organigramme first: the officer-kind role assignments are the
   * source of truth and `ac_mandates` only holds a copy, which `syncOfficer`
   * silently skips when no term is recorded for that year. Reading only the term
   * left a club that named its président in the organigramme, but never recorded
   * its term, open to every member forever. The term's columns are still merged
   * in, for a président picked there without any role assignment.
   *
   * Year: the running term's, else the newest organigramme year. Same rule as
   * `AcStructureService.currentStructureYear`, and never the clock: A&C teams
   * hand over in May, the A&C calendar turns in August. The fallback only runs
   * for an org with no recorded term, which has at most one year of chart.
   */
  private async officerMembershipIds(orgId: string): Promise<string[]> {
    const current = await this.mandates.currentFor(orgId);
    let year = current?.mandateYear ?? null;
    if (!year) {
      const [row] = await this.db
        .select({ year: max(acMemberRoles.mandateYear) })
        .from(acMemberRoles)
        .where(eq(acMemberRoles.orgId, orgId));
      year = row?.year ?? null;
    }
    const seats = year
      ? await this.db
          .select({ membershipId: acMemberRoles.membershipId })
          .from(acMemberRoles)
          .where(
            and(
              eq(acMemberRoles.orgId, orgId),
              eq(acMemberRoles.mandateYear, year),
              isNotNull(acMemberRoles.officerKind),
            ),
          )
      : [];
    const ids = [
      ...seats.map((s) => s.membershipId),
      current?.presidentMembershipId,
      current?.treasurerMembershipId,
    ].filter((id): id is string => !!id);
    return [...new Set(ids)];
  }

  private async mayManage(
    user: AuthenticatedUser,
    orgId: string,
    preloadedOfficers?: string[],
  ): Promise<boolean> {
    if (user.group !== AuthGroup.AC_ACCOUNT) return true;
    if (isImpersonating(user) || user.isRoleAccount) return true;
    const officerMembershipIds = preloadedOfficers ?? (await this.officerMembershipIds(orgId));
    // Bootstrap: nobody linked yet, so the président the BDE named (and anyone
    // else holding access) can record the term and its officers. From then on
    // only they manage.
    if (officerMembershipIds.length === 0) return true;
    const personId = await this.students.findIdByAuthUser(user.sub);
    if (!personId) return false;
    return this.isOfficer(personId, officerMembershipIds);
  }

  /** `isOfficer` for a login rather than a person: the module gate's fallback. */
  private async isOfficerOf(userId: string, orgId: string): Promise<boolean> {
    const personId = await this.students.findIdByAuthUser(userId);
    return !!personId && this.isOfficer(personId, await this.officerMembershipIds(orgId));
  }

  /**
   * Is this person the président(e) or trésorier(e) of the org, as the
   * organigramme and the running term say?
   *
   * Factored out of `mayManage` so the module rule (`allows`) cannot drift from
   * the management rule: both answer "is this person an officer" the same way.
   */
  private async isOfficer(personId: string, officerMembershipIds: string[]): Promise<boolean> {
    if (officerMembershipIds.length === 0) return false;
    const [row] = await this.db
      .select({ id: orgMemberships.id })
      .from(orgMemberships)
      .where(
        and(
          inArray(orgMemberships.id, officerMembershipIds),
          eq(orgMemberships.studentId, personId),
          isNull(orgMemberships.archivedAt),
        ),
      )
      .limit(1);
    return !!row;
  }

  private async revokeQuietly(payload: AcMembershipEndedPayload): Promise<void> {
    await this.db
      .update(acAccess)
      .set({ revokedAt: new Date(), revokedBy: payload.userId })
      .where(
        and(
          eq(acAccess.orgId, payload.orgId),
          eq(acAccess.studentId, payload.studentId),
          isNull(acAccess.revokedAt),
        ),
      );
  }

  private frontendUrl(): string {
    return (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/+$/, "");
  }

  /**
   * The org's live fiche logo, as bytes for the welcome mail's header.
   *
   * Null whenever anything is missing, which is the normal case: an org the BDE
   * is only now opening a space for has no approved fiche yet. Never throws, a
   * missing logo must not cost the président their mail.
   */
  private async acLogo(orgId: string): Promise<AcLogo | null> {
    try {
      const profile = (await this.submissions.getLiveSection(
        orgId,
        "AC_PROFILE",
      )) as AcProfilePayload | null;
      // Stored as the path this API minted (`/api/application/ac-logos/<uuid>.<ext>`);
      // the bucket read takes the filename alone.
      const filename = profile?.logoUrl?.split("/").pop();
      if (!filename) return null;
      const content = await readFile(this.files.resolveInBucket("ac-logos", filename));
      return { filename, content };
    } catch {
      return null;
    }
  }
}
