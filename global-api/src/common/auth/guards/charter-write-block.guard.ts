import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { AuthGroup, isImpersonating, type AuthenticatedUser } from "../types";
import { ALLOW_GROUPS_KEY } from "../decorators/groups.decorator";
import { ALLOW_WHILE_CHARTER_BLOCKED_KEY } from "../decorators/allow-while-charter-blocked.decorator";
import { computeCharterStatus } from "../charter-access";
import { loadCharterFacts } from "../charter-facts";

/** Verbs that read. Everything else is a write and is blocked by default. */
export const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Enforces the A&C charter: a club or association whose charter lapsed more than
 * the grace window ago keeps every read and loses every write. Both types are
 * gated on identical terms, each against the charter published for its own type,
 * and an organization whose type has no charter in force is never gated.
 *
 * FAILS CLOSED, unlike every other guard in this chain, and the asymmetry is the
 * point. `@AllowGroups` and `@RequireVerifiedStudent` gate a named surface, so a
 * route that forgets them being reachable is an acceptable default. This rule is
 * "no writes at all", and it has to cover a module written next year whose
 * author has never heard of it. So the classifier is the HTTP verb, and
 * `@AllowWhileCharterBlocked()` is the narrow exception.
 *
 * Registered LAST in the chain, for the reason auth.module.ts already gives
 * about VerifiedStudentGuard: it must not pay for requests the guards above have
 * already rejected. Being a guard rather than an interceptor also matters, since
 * Nest runs guards first and a blocked multipart POST is therefore refused
 * before FileInterceptor buffers fifteen megabytes into memory.
 *
 * Costs ONE indexed query, and only for an A&C service account, on a mutating
 * verb, on a route that has not opted out, when not impersonating. Nothing is
 * cached: the repo has twice written down why an authorization decision must not
 * hang off the five-minute cookie cache (see the kill-switch and impersonation
 * notes in session.guard.ts), and staleness would be wrong in both directions
 * here. A validated charter leaving an association blocked for five more minutes
 * is a support call on the very action the BDE just performed for them.
 */
@Injectable()
export class CharterWriteBlockGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const user = request.user;

    // Only a service account acting AS its organization is ever blocked. A BDE
    // member editing the same organization from /assos-clubs is unaffected: the
    // block is on the organization's own credential, not on its data.
    if (!user || user.group !== AuthGroup.AC_ACCOUNT) return true;

    // "Remove write but keep read" is the whole rule.
    if (READ_METHODS.has(request.method)) return true;

    // A BDI "agissant en tant que" this organization is resolved AS the
    // organization by SessionGuard, so they arrive here carrying AC_ACCOUNT and
    // would be blocked with it. That would be a trap rather than a policy:
    // impersonation.controller deliberately declares no @AllowGroups, so
    // POST /impersonation/stop is itself an A&C-reachable mutating route, and
    // the only escape from a blocked impersonation would be clearing the cookie.
    // Checked on `impersonator`, never on hasFullAccess(): under impersonation
    // the tier resolved onto the request is the TARGET's, which is false here.
    if (isImpersonating(user)) return true;

    if (this.isExempt(context)) return true;

    // Routes an A&C reaches only because GroupsGuard fails open are person-facing
    // rather than organization-facing: the /me pair, a personal expense claim,
    // registering for an event, the public TD lookup. The charter is an
    // obligation of the ORGANIZATION, so the block applies exactly where the
    // platform deliberately admits an A&C acting as one. The coverage spec pins
    // both sides of that line, so a future org-publishing route landing on an
    // undeclared controller is a build failure and not a silent hole.
    if (!this.isDeclaredAcSurface(context)) return true;

    // A service account with no bound org can write nothing meaningful anyway,
    // and every service refuses it with an accurate message. Answering with a
    // charter error instead would send somebody looking at the wrong problem.
    if (!user.orgId) return true;

    // Deliberately not wrapped: a database failure here should surface as a 500,
    // not be converted into "your charter has expired". Given the connection
    // exhaustion incident, a policy-shaped answer to an infrastructure problem is
    // the worst of both.
    const facts = await loadCharterFacts(this.db, user.orgId);
    const status = computeCharterStatus(facts);
    if (!status.writeBlocked) return true;

    // A distinct code, like SCHOOL_EMAIL_NOT_VERIFIED: the dashboard has to tell
    // this apart from a generic refusal to show the banner and the upload link
    // instead of a failure toast. Nothing leaks, since the caller is being told
    // about its own organization.
    throw new ForbiddenException({
      code: "CHARTER_EXPIRED",
      message:
        "La charte de ton organisation n'est plus à jour. La consultation reste ouverte, " +
        "les modifications sont suspendues jusqu'à la validation de la nouvelle charte par le BDE.",
      expiresOn: status.expiresOn,
      blocksOn: status.blocksOn,
    });
  }

  private isExempt(context: ExecutionContext): boolean {
    return (
      this.reflector.getAllAndOverride<boolean>(ALLOW_WHILE_CHARTER_BLOCKED_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) === true
    );
  }

  /** Whether this route explicitly admits an A&C, rather than merely failing open. */
  private isDeclaredAcSurface(context: ExecutionContext): boolean {
    const groups = this.reflector.getAllAndOverride<AuthGroup[]>(ALLOW_GROUPS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    return !!groups && groups.includes(AuthGroup.AC_ACCOUNT);
  }
}
