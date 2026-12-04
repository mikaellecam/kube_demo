import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
  forwardRef,
} from "@nestjs/common";
import { ModuleRef, Reflector } from "@nestjs/core";
import { fromNodeHeaders } from "better-auth/node";
import { eq } from "drizzle-orm";
import type { Request } from "express";
import { AUTH_INSTANCE } from "../auth.tokens";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import { ALLOW_STUDENTS_KEY } from "../decorators/allow-students.decorator";
import {
  AcLevels,
  AuthGroup,
  AuthenticatedUser,
  PermissionGrant,
  derivesRoleAccount,
  resolveAuthGroup,
} from "../types";
import type { BetterAuthInstance } from "../better-auth";
import { session } from "../entities/session.schema";
import { user as userTable } from "../entities/user.schema";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { PermissionsService } from "@modules/permissions/services/permissions.service";
import { StudentResolverService } from "@modules/students/services/student-resolver.service";
import { AcAccessService } from "@modules/ac-access/services/ac-access.service";
import { splitName } from "../split-name";
import { identityKindFor } from "../onboarding";

@Injectable()
export class SessionGuard implements CanActivate {
  private readonly logger = new Logger(SessionGuard.name);

  constructor(
    private readonly reflector: Reflector,
    @Inject(AUTH_INSTANCE) private readonly auth: BetterAuthInstance,
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    // Resolved lazily to break the circular import (auth ↔ permissions/students).
    @Inject(forwardRef(() => ModuleRef)) private readonly moduleRef: ModuleRef,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<Request>();

    if (request.url.startsWith("/api/auth") || request.url.startsWith("/api/docs")) {
      return true;
    }

    const result = await this.auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
    });

    if (!result?.user || !result.session) {
      throw new UnauthorizedException();
    }

    const rawUser = result.user as {
      id: string;
      email: string;
      name: string;
      groups?: string[];
      orgId?: string | null;
    };

    // Local kill switch, checked before this request can do anything else. Read
    // LIVE from the row rather than taken off the better-auth payload: in
    // production the session is cookie-cached for 5 minutes, so a payload-based
    // check would keep an offboarded account working for that long. This is the
    // only mechanism that revokes access without waiting for a session to
    // expire — which, since better-auth slides `expiresAt` forward on activity,
    // otherwise never happens for someone who keeps using the app.
    const accountFlags = await this.loadAccountFlags(rawUser.id);
    if (accountFlags.disabled) {
      throw new ForbiddenException({
        code: "ACCOUNT_DISABLED",
        message: "Ce compte a été désactivé.",
      });
    }

    const groups = Array.isArray(rawUser.groups) ? [...new Set(rawUser.groups)] : [];
    const group = resolveAuthGroup(groups);

    if (!group) {
      throw new ForbiddenException({
        code: "GROUP_NOT_RECOGNISED",
        message: "Your account is not in any recognised BDE group.",
      });
    }

    // Auto-claim foundation: on every session belonging to a PERSON, ensure a
    // `students` row is linked to this Authentik login. Best-effort — never
    // fail the request because the claim couldn't run. Powers the mobile app
    // + the QR/scan flow that will read `students.id`.
    //
    // This used to be `group === AuthGroup.STUDENTS`. It covers BDE staff now
    // because a BDE member uses ONE account across the dashboard and the app,
    // and the mobile onboarding refuses outright without a fiche
    // (`students.service.ts` completeOnboarding → NO_STUDENT_PROFILE). Keying
    // on "is a person" rather than on the group is also what stops it drifting
    // again the next time a group is added.
    //
    // Role accounts are the exclusion, not a group: `bdi@` and every A&C service
    // account are positions handed to the next holder each mandate, and linking
    // one gives them the previous holder's card, cotisation and profile.
    if (!accountFlags.isRoleAccount) {
      await this.autoClaimStudent(rawUser, group);
    }

    // The caller's own (real) identity. Grants skipped for BDI (grant bypass).
    const grants = await this.loadGrants(rawUser.id, group);
    let user: AuthenticatedUser = {
      sub: rawUser.id,
      email: rawUser.email,
      name: rawUser.name,
      groups,
      group,
      orgId: rawUser.orgId ?? null,
      isRoleAccount: accountFlags.isRoleAccount,
      fullAccess: accountFlags.fullAccess,
      grants,
      impersonator: null,
    };

    // BDI impersonation: only a BDI may impersonate — TRUE `bdi` membership,
    // never hasFullAccess(). Only ImpersonationController writes
    // `impersonatedUserId` and it refuses the bureau tier, so a tier login can
    // never have one; keeping the READ on real membership too means even a
    // hand-written row could not be consumed by them.
    // The target user id lives on
    // the session row (set by the impersonation controller). We read it LIVE
    // from the DB — not from the better-auth session payload — so the cookie
    // cache can't serve a stale value and start/stop takes effect on the next
    // request. When set + valid, the request is resolved AS the impersonated
    // user, with the real BDI preserved in `impersonator` for audit.
    const sessionContext =
      group === AuthGroup.BDI || !accountFlags.isRoleAccount
        ? await this.loadSessionContext(result.session.id)
        : { impersonatedUserId: null, actingOrgId: null };

    if (group === AuthGroup.BDI && sessionContext.impersonatedUserId) {
      const target = await this.resolveImpersonationTarget(sessionContext.impersonatedUserId);
      if (target) {
        user = {
          ...target,
          impersonator: { sub: rawUser.id, email: rawUser.email, name: rawUser.name },
        };
      } else {
        // Stale/invalid target (deleted, ungrouped, or a student) — ignore it
        // and act as the BDI rather than fail the whole request.
        this.logger.warn(
          `Ignoring invalid impersonation target ${sessionContext.impersonatedUserId}`,
        );
      }
    }

    // A PERSON acting for an A&C on the dashboard (modules/ac-access). The
    // request is resolved as that organization, exactly like the old shared
    // service account: every org-scoped check reads only `group` and `orgId`,
    // so all of them apply unchanged. `sub`, `email` and `name` stay the
    // person's own, which is the point: the audit log and every `created_by`
    // now name who actually did it.
    //
    // Grants and the bureau tier are dropped for the duration. The GrantGuard
    // bypass for AC_ACCOUNT is guard-level only, and services still call
    // `userHasGrant` directly, so a BDE member's own `member-card` grant carried
    // into this mode would reach code paths written for an org account.
    //
    // Re-validated on every request against a live `ac_access` row, so revoking
    // access or archiving the person takes effect immediately; a stale choice is
    // ignored rather than refused. Never for a role account (the org's own
    // credential is already scoped) nor under impersonation (that wins).
    //
    // The same row carries what the person may do per module (GENERAL-108),
    // read here once so AcModuleGuard decides most requests without a query.
    const acLevels =
      !user.impersonator && !accountFlags.isRoleAccount && sessionContext.actingOrgId
        ? await this.actingLevels(rawUser.id, sessionContext.actingOrgId)
        : null;
    if (acLevels && sessionContext.actingOrgId) {
      user = {
        ...user,
        group: AuthGroup.AC_ACCOUNT,
        orgId: sessionContext.actingOrgId,
        grants: [],
        fullAccess: false,
        acLevels,
      };
    }

    // Read off the FINAL group, after the substitution above: a student acting
    // for their club is admitted as that club, and a student who is not stays
    // blocked. Nothing between the top of this method and here lets a request
    // through, so evaluating it this late grants nothing early.
    if (user.group === AuthGroup.STUDENTS) {
      // The dashboard is BDE-only, so students are blocked by default. The
      // mobile app's student-facing routes opt in with @AllowStudents().
      const allowStudents = this.reflector.getAllAndOverride<boolean>(ALLOW_STUDENTS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (!allowStudents) {
        throw new ForbiddenException({
          code: "STUDENTS_NOT_ALLOWED",
          message:
            "Le tableau de bord est réservé à l'équipe BDE et aux assos. Les étudiants utilisent l'application mobile.",
        });
      }
    }

    (request as Request & { user: AuthenticatedUser }).user = user;
    return true;
  }

  /**
   * The levels this login's person holds on their live access to the org, or
   * null without one. Best-effort in the fail-CLOSED direction: a lookup failure
   * leaves the caller as themselves.
   */
  private async actingLevels(userId: string, orgId: string): Promise<AcLevels | null> {
    try {
      const access = this.moduleRef.get(AcAccessService, { strict: false });
      return await access.levelsFor(userId, orgId);
    } catch (err) {
      this.logger.error(`Acting-org check failed for ${userId}: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * Module grants from the permission_grants table. Skipped for BDI (grant
   * bypass) and for AC_ACCOUNT. Best-effort: a load failure (or early-bootstrap
   * unavailability) falls through to an empty set, which fails closed for grant
   * checks.
   *
   * AC_ACCOUNT holds no grants BY DESIGN (see grant.guard.ts), but "by design"
   * was only ever true of the data: any row hand-issued to an A&C login between
   * two annual resets was loaded here and became real. Two things then broke.
   * `userHasGrant` started returning true for that account, which is exactly
   * what `member-card.service.ts` and `registrations.service.ts` must never see
   * — the first hands out standing scanner access to any student's identity.
   * And /api/me shipped the grant to the dashboard, whose sidebar gates its
   * badge queries on grants alone, so an impersonated A&C fired
   * GET /api/events/moderation and took a 403 (BDE-only by group) on every page
   * load. The acting-org substitution below already forces `grants: []`; doing
   * it here covers the other way in, an impersonated A&C service account, and
   * makes the invariant structural instead of a property of the table.
   *
   * NOT skipped for the bureau full-access tier, deliberately: that login is
   * BDE_STAFF and keeps loading its real grants, so /api/me stays truthful about
   * what it holds underneath and clearing the switch falls back to exactly those
   * grants on the very next request rather than to nothing.
   */
  private async loadGrants(userId: string, group: AuthGroup): Promise<PermissionGrant[]> {
    if (group === AuthGroup.BDI || group === AuthGroup.AC_ACCOUNT) return [];
    try {
      const perms = this.moduleRef.get(PermissionsService, { strict: false });
      return await perms.loadGrantsForUser(userId);
    } catch {
      return [];
    }
  }

  /**
   * Local per-account flags, read LIVE from the row on every request (never
   * from the better-auth session payload, which the production cookie cache can
   * serve stale for up to 5 minutes).
   *
   * `disabled` is the kill switch. `isRoleAccount` marks a login that is a
   * POSITION rather than a person — `bdi@`, handed to the next BDI each
   * mandate, and the shared `a&c-account`s — which may authenticate and hold
   * grants but may never be linked to a `students` row.
   */
  private async loadAccountFlags(
    userId: string,
  ): Promise<{ disabled: boolean; isRoleAccount: boolean; fullAccess: boolean }> {
    const [row] = await this.db
      .select({
        disabledAt: userTable.disabledAt,
        isRoleAccount: userTable.isRoleAccount,
        fullAccess: userTable.fullAccess,
        groups: userTable.groups,
        orgId: userTable.orgId,
      })
      .from(userTable)
      .where(eq(userTable.id, userId))
      .limit(1);
    if (!row) return { disabled: false, isRoleAccount: false, fullAccess: false };

    const isRoleAccount =
      row.isRoleAccount || derivesRoleAccount(row.groups ?? [], row.orgId ?? null);

    // Self-heal, STICKY: only ever false → true, never the reverse. That
    // direction matters. `groups` and `orgId` are rewritten from the OIDC claim
    // at every sign-in, so a mapping that silently stops emitting them would,
    // under a recompute-both-ways rule, quietly turn a shared bureau login back
    // into a linkable one — the fail-open shape this flag exists to prevent.
    // Clearing it stays a deliberate act (see AdminUsersController).
    //
    // Costs one UPDATE per account, once, on its first request after this
    // shipped or after provisioning; every later request reads `true` from the
    // row and skips the branch. Awaited rather than fired and forgotten so a
    // BDI cannot win a race against it on that first request. Not audited: the
    // write is deterministic from two columns already on the row, is idempotent
    // and only ever tightens.
    if (isRoleAccount && !row.isRoleAccount) {
      await this.db.update(userTable).set({ isRoleAccount: true }).where(eq(userTable.id, userId));
    }

    return { disabled: row.disabledAt != null, isRoleAccount, fullAccess: row.fullAccess };
  }

  /**
   * The app-owned state on this session row: who a BDI is impersonating, and
   * which A&C a person is acting for. Read LIVE (not from the cookie-cached
   * payload) so a switch takes effect on the very next request.
   */
  private async loadSessionContext(
    sessionId: string,
  ): Promise<{ impersonatedUserId: string | null; actingOrgId: string | null }> {
    const [row] = await this.db
      .select({
        impersonatedUserId: session.impersonatedUserId,
        actingOrgId: session.actingOrgId,
      })
      .from(session)
      .where(eq(session.id, sessionId))
      .limit(1);
    return {
      impersonatedUserId: row?.impersonatedUserId ?? null,
      actingOrgId: row?.actingOrgId ?? null,
    };
  }

  /**
   * Build the effective AuthenticatedUser for an impersonation target. Returns
   * null when the target no longer exists, has no recognised group, or is a
   * student (students are never impersonatable — the start endpoint rejects
   * them, this is defence in depth).
   */
  private async resolveImpersonationTarget(userId: string): Promise<AuthenticatedUser | null> {
    const [target] = await this.db
      .select({
        id: userTable.id,
        email: userTable.email,
        name: userTable.name,
        groups: userTable.groups,
        orgId: userTable.orgId,
        disabledAt: userTable.disabledAt,
        isRoleAccount: userTable.isRoleAccount,
        fullAccess: userTable.fullAccess,
      })
      .from(userTable)
      .where(eq(userTable.id, userId))
      .limit(1);
    if (!target) return null;
    // A disabled account must not be reachable by impersonating it either —
    // otherwise the kill switch is bypassable by any BDI.
    if (target.disabledAt != null) return null;

    const groups = Array.isArray(target.groups) ? [...new Set(target.groups)] : [];
    const group = resolveAuthGroup(groups);
    if (!group || group === AuthGroup.STUDENTS) return null;

    return {
      sub: target.id,
      email: target.email,
      name: target.name,
      groups,
      group,
      orgId: target.orgId ?? null,
      isRoleAccount: target.isRoleAccount,
      // The TARGET's tier, not the impersonator's. A BDI impersonating a bureau
      // member therefore sees what that member sees, and loses the @BdiOnly()
      // core for the duration — consistent with how group and grants already
      // behave here, and it cannot escalate because BDI is a superset.
      fullAccess: target.fullAccess,
      grants: await this.loadGrants(target.id, group),
      impersonator: null,
    };
  }

  /**
   * Best-effort find/create/claim of the `students` row for this Authentik
   * user. Errors are swallowed (logged) so a downstream issue doesn't break
   * sign-in. The resolver is idempotent — subsequent calls short-circuit on
   * the `userId` match.
   */
  private async autoClaimStudent(
    rawUser: {
      id: string;
      email: string;
      name: string;
    },
    group: AuthGroup,
  ): Promise<void> {
    try {
      const resolver = this.moduleRef.get(StudentResolverService, { strict: false });
      const { firstName, lastName } = splitName(rawUser.name);
      const isStudentLogin = group === AuthGroup.STUDENTS;
      await resolver.resolveOrCreate({
        userId: rawUser.id,
        // The sign-in address goes to the column that describes it. For a
        // student login `routeEmail` sorts it: an @insa-hdf.fr address becomes
        // the (still unverified) schoolEmail, anything else becomes
        // personalEmail.
        //
        // A BDE login's @bde-insa-hdf.com address is neither, so it is passed
        // at all. Routing it as a student address filed it under
        // `personalEmail`, and every BDE member's fiche then rendered their work
        // address as "Mail perso". `bdeEmail` is its column, and
        // `complete-profile` writes it a moment later.
        //
        // Deliberately NOT written here as well: `students_bde_email_uniq` is a
        // partial unique, so an orphaned fiche still holding that address (a
        // deleted-then-recreated Authentik account, which is what testing does)
        // would make this insert throw on every single request.
        schoolEmail: isStudentLogin ? rawUser.email : null,
        firstName,
        lastName,
        identityKind: identityKindFor(group),
        allowNameMatch: false,
        createdVia: "AUTHENTIK_CLAIM",
        createdBy: rawUser.id,
      });
    } catch (err) {
      // Not a warning: a login that fails to bind has NO student profile, so
      // the member card 404s, push registration writes no token, and onboarding
      // loops on "Aucun profil étudiant n'est lié à ce compte." Still swallowed
      // so sign-in itself survives, but it must be findable in the logs.
      this.logger.error(
        `Identity link failed for ${rawUser.email} (${rawUser.id}) — this account has no student profile: ${(err as Error).message}`,
      );
    }
  }
}
