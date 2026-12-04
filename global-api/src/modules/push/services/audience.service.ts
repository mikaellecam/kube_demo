import { BadRequestException, ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { students } from "@modules/students/entities/student.schema";
import { studentIdentities } from "@modules/students/entities/student-identity.schema";
import { events } from "@modules/events/entities/event.schema";
import {
  eventRegistrations,
  eventRegistrationStatusEnum,
} from "@modules/events/entities/event-registration.schema";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import { acAlumni } from "@modules/ac-structure/entities/ac-alumni.schema";
import { orgSubscriptions } from "@modules/subscriptions/entities/org-subscription.schema";
import { bdePoleMembers } from "@modules/bde/entities/bde-pole-member.schema";
import { AuthGroup, effectiveOrgId, type AuthenticatedUser } from "@common/auth/types";
import type { AudienceSpec } from "../entities/notification-campaign.schema";

type RegStatus = (typeof eventRegistrationStatusEnum.enumValues)[number];
const DEFAULT_REG_STATUSES: RegStatus[] = ["CONFIRMED", "WAITLISTED", "REGISTERED"];

/**
 * "Has an app account and can actually receive a push" — at least one live
 * login. Replaces the old `students.user_id IS NOT NULL` proxy.
 *
 * Deliberately EXISTS and not a join: joining `student_identities` yields one
 * row per LOGIN, so anyone holding both a student and a BDE account would be
 * counted twice and pushed twice. `allStudents()` and `cohort()` return their
 * rows straight to the sender without deduping, so the shape matters.
 */
const HAS_LIVE_IDENTITY = sql`EXISTS (
  SELECT 1 FROM ${studentIdentities}
  WHERE ${studentIdentities.studentId} = ${students.id}
    AND ${studentIdentities.revokedAt} IS NULL
)`;

/**
 * Resolves an audience spec to a deduped list of studentIds, reading the domain
 * tables directly (read-only cross-cutting query, like SpendingEntitiesService's
 * FK checks). Enforces A&C scoping: an AC account — or a BDI acting as one — may
 * only target its own org's members or its own events' registrants.
 */
@Injectable()
export class AudienceService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async resolve(spec: AudienceSpec, user: AuthenticatedUser): Promise<string[]> {
    await this.assertAllowed(spec, user);
    switch (spec.kind) {
      case "all":
        return this.allStudents();
      case "cohort":
        return this.cohort(spec.filiereId, spec.promotion);
      case "event":
        if (!spec.eventId) throw new BadRequestException("eventId requis");
        return this.eventRegistrants(spec.eventId, spec.statuses);
      case "org":
        if (!spec.orgId) throw new BadRequestException("orgId requis");
        return this.orgMembers(spec.orgId);
      case "subscribers":
        if (!spec.orgId) throw new BadRequestException("orgId requis");
        return this.orgSubscribers(spec.orgId);
      case "pole":
        if (!spec.poleId) throw new BadRequestException("poleId requis");
        return this.poleMembers(spec.poleId);
      default:
        throw new BadRequestException("Audience invalide.");
    }
  }

  /**
   * The org an AC account is constrained to, or null for a broad (BDI / BDE)
   * sender. An impersonating BDI is resolved AS the A&C account, so this
   * naturally scopes them too.
   *
   * An AC_ACCOUNT whose `orgId` is null is REFUSED rather than returned as null:
   * null is the "broad sender" signal, so returning it for an unbound A&C let a
   * misprovisioned service account (one whose Authentik `org_id` attribute never
   * landed) push a notification to every student on the platform, with no grant.
   * Fail closed — an unscoped A&C has no audience it could legitimately address.
   */
  private scopeOrg(user: AuthenticatedUser): string | null {
    if (user.group === AuthGroup.AC_ACCOUNT) {
      const orgId = effectiveOrgId(user);
      if (!orgId) {
        throw new ForbiddenException(
          "Ce compte de service A&C n'est rattaché à aucune organisation.",
        );
      }
      return orgId;
    }
    return null;
  }

  private async assertAllowed(spec: AudienceSpec, user: AuthenticatedUser): Promise<void> {
    const scope = this.scopeOrg(user);
    if (!scope) return; // BDI / BDE staff broad sends (grant-gated in the service)
    // An A&C may NOT broadcast generally — only to its own subscribers (the
    // opt-in audience), plus its own events' registrants. Anything else is 403.
    if (spec.kind === "subscribers" && spec.orgId === scope) return;
    if (spec.kind === "event" && spec.eventId) {
      const [ev] = await this.db
        .select({ ownerOrgId: events.ownerOrgId })
        .from(events)
        .where(and(eq(events.id, spec.eventId), isNull(events.deletedAt)))
        .limit(1);
      if (ev?.ownerOrgId === scope) return;
    }
    throw new ForbiddenException("Audience non autorisée pour ce compte.");
  }

  /**
   * A scoped sender (an A&C, or a BDI acting as one) may deep-link a broadcast
   * ONLY to one of its own org's events. Broad senders (BDI / BDE staff) may
   * link any event. Mirrors the audience scoping so the "Lien de la
   * notification" target can't point at another org's event.
   */
  async assertEventLinkAllowed(
    eventId: string | undefined,
    user: AuthenticatedUser,
  ): Promise<void> {
    if (!eventId) return;
    const scope = this.scopeOrg(user);
    if (!scope) return;
    const [ev] = await this.db
      .select({ ownerOrgId: events.ownerOrgId })
      .from(events)
      .where(and(eq(events.id, eventId), isNull(events.deletedAt)))
      .limit(1);
    if (ev?.ownerOrgId !== scope) {
      throw new ForbiddenException("Lien d'événement non autorisé pour ce compte.");
    }
  }

  private async allStudents(): Promise<string[]> {
    const rows = await this.db
      .select({ id: students.id })
      .from(students)
      .where(and(HAS_LIVE_IDENTITY, isNull(students.archivedAt)));
    return rows.map((r) => r.id);
  }

  private async cohort(filiereId?: string, promotion?: string): Promise<string[]> {
    const conds = [HAS_LIVE_IDENTITY, isNull(students.archivedAt)];
    if (filiereId) conds.push(eq(students.filiereId, filiereId));
    if (promotion) conds.push(eq(students.promotion, promotion));
    const rows = await this.db
      .select({ id: students.id })
      .from(students)
      .where(and(...conds));
    return rows.map((r) => r.id);
  }

  private async eventRegistrants(eventId: string, statuses?: string[]): Promise<string[]> {
    const valid = eventRegistrationStatusEnum.enumValues as string[];
    const wanted = (statuses?.length ? statuses : DEFAULT_REG_STATUSES).filter(
      (s): s is RegStatus => valid.includes(s),
    );
    if (wanted.length === 0) return [];
    const rows = await this.db
      .select({ studentId: eventRegistrations.studentId })
      .from(eventRegistrations)
      .where(
        and(
          eq(eventRegistrations.eventId, eventId),
          inArray(eventRegistrations.status, wanted),
          isNull(eventRegistrations.deletedAt),
        ),
      );
    return [...new Set(rows.map((r) => r.studentId))];
  }

  /**
   * Everyone with a live roster row in this org, MINUS anyone recorded as an
   * alumnus of it.
   *
   * The alumni exclusion is not cosmetic. Under the passation model a departure
   * does NOT archive the outgoing membership (last year's org chart and the
   * member card both depend on it staying), so without this filter a club would
   * keep pushing to every person who has ever left it.
   *
   * Still deliberately NOT scoped to a mandate year, which is the other obvious
   * narrowing. An org that has never run a passation has only ever had one
   * mandate's worth of rows, and mandate-scoping would silently empty its
   * audience.
   */
  private async orgMembers(orgId: string): Promise<string[]> {
    const rows = await this.db
      .select({ studentId: orgMemberships.studentId })
      .from(orgMemberships)
      .where(
        and(
          eq(orgMemberships.orgId, orgId),
          isNull(orgMemberships.archivedAt),
          sql`NOT EXISTS (
            SELECT 1 FROM ${acAlumni}
            WHERE ${acAlumni.orgId} = ${orgMemberships.orgId}
              AND ${acAlumni.studentId} = ${orgMemberships.studentId}
              AND ${acAlumni.deletedAt} IS NULL
          )`,
        ),
      );
    return [...new Set(rows.map((r) => r.studentId))];
  }

  /**
   * Students opted in to this org's notifications (org_subscriptions, live).
   * Restricted to claimed, non-archived students so the count matches who can
   * actually receive a push. This is the A&C's only general-broadcast audience.
   */
  private async orgSubscribers(orgId: string): Promise<string[]> {
    const rows = await this.db
      .select({ studentId: orgSubscriptions.studentId })
      .from(orgSubscriptions)
      .innerJoin(students, eq(students.id, orgSubscriptions.studentId))
      .where(
        and(
          eq(orgSubscriptions.orgId, orgId),
          isNull(orgSubscriptions.deletedAt),
          HAS_LIVE_IDENTITY,
          isNull(students.archivedAt),
        ),
      );
    return [...new Set(rows.map((r) => r.studentId))];
  }

  private async poleMembers(poleId: string): Promise<string[]> {
    const rows = await this.db
      .select({ studentId: bdePoleMembers.studentId })
      .from(bdePoleMembers)
      .where(and(eq(bdePoleMembers.poleId, poleId), isNull(bdePoleMembers.deletedAt)));
    return [...new Set(rows.map((r) => r.studentId))];
  }
}
