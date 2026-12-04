import { ForbiddenException, Injectable } from "@nestjs/common";
import {
  AuthGroup,
  effectiveOrgId,
  GrantLevel,
  hasFullAccess,
  userHasGrant,
  type AuthenticatedUser,
} from "@common/auth/types";
import { StudentsService } from "@modules/students/services/students.service";
import { BdePoleMembersService } from "@modules/bde/services/bde-pole-members.service";
import type { Event } from "../entities/event.schema";

/**
 * Who authors app events with no further question: the bureau and BDI, an
 * `events` WRITE holder, and an A&C account (which the service pins to its own
 * org). Any other BDE member only drafts from a project (`canDraftAppEvent`).
 */
export function mayAuthorAppEvents(user: AuthenticatedUser): boolean {
  return (
    hasFullAccess(user) ||
    userHasGrant(user, "events", GrantLevel.WRITE) ||
    user.group === AuthGroup.AC_ACCOUNT
  );
}

/**
 * GENERAL-161: every BDE member may draft an app event that belongs to an event
 * project, for as long as students cannot see it. Publishing it, and editing it
 * once it is live, keep the `events` WRITE grant. A `PENDING` event is not a
 * draft: the review path is dormant, but whatever sits there was submitted.
 */
export function canDraftAppEvent(
  user: AuthenticatedUser,
  event: Pick<Event, "projectId" | "moderationStatus">,
): boolean {
  return (
    user.group === AuthGroup.BDE_STAFF &&
    event.projectId !== null &&
    (event.moderationStatus === "DRAFT" || event.moderationStatus === "REJECTED")
  );
}

/**
 * Who may see an event and who may edit its shotgun list. No guard can answer
 * either: both depend on the event's organising pôle and on the PERSON behind
 * the login, so they live here, in the service layer, and every route of
 * `EventRosterController` goes through them (pinned by grant-coverage.spec.ts).
 *
 *  - Edit the list (exclude, re-include, swap): the admins (`hasFullAccess`),
 *    the A&C that owns the event, and the current members of the organising
 *    pôle (`ownerPoleId`), with or without an `events` grant. An `events` grant
 *    alone does not let you edit another pôle's list.
 *  - See the event, its list and its history: everyone who may edit it, plus
 *    `events` READ holders.
 */
@Injectable()
export class EventAccessService {
  constructor(
    private readonly students: StudentsService,
    private readonly poleMembers: BdePoleMembersService,
  ) {}

  /** Current-mandate pôles of the person behind a BDE login; empty otherwise. */
  async myPoleIds(user: AuthenticatedUser): Promise<string[]> {
    if (user.group !== AuthGroup.BDE_STAFF) return [];
    const studentId = await this.students.findIdByAuthUser(user.sub);
    return studentId ? this.poleMembers.currentPoleIdsOf(studentId) : [];
  }

  async canManageRoster(
    user: AuthenticatedUser,
    event: Pick<Event, "ownerOrgId" | "ownerPoleId">,
  ): Promise<boolean> {
    if (hasFullAccess(user)) return true;
    if (user.group === AuthGroup.AC_ACCOUNT) return event.ownerOrgId === effectiveOrgId(user);
    if (!event.ownerPoleId) return false;
    return (await this.myPoleIds(user)).includes(event.ownerPoleId);
  }

  async canView(
    user: AuthenticatedUser,
    event: Pick<Event, "ownerOrgId" | "ownerPoleId">,
  ): Promise<boolean> {
    // userHasGrant is false for an A&C account by design, so it falls through
    // to ownership.
    if (userHasGrant(user, "events", GrantLevel.READ)) return true;
    return this.canManageRoster(user, event);
  }

  async assertCanView(
    user: AuthenticatedUser,
    event: Pick<Event, "ownerOrgId" | "ownerPoleId">,
  ): Promise<void> {
    if (!(await this.canView(user, event))) {
      throw new ForbiddenException("Tu n'as pas accès à cet événement.");
    }
  }

  async assertCanManageRoster(
    user: AuthenticatedUser,
    event: Pick<Event, "ownerOrgId" | "ownerPoleId">,
  ): Promise<void> {
    if (!(await this.canManageRoster(user, event))) {
      throw new ForbiddenException(
        "Seul·e·s les membres du pôle organisateur et les admins peuvent modifier ce shotgun.",
      );
    }
  }
}
