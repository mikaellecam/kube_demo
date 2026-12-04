import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { IsString, MinLength } from "class-validator";
import { fromNodeHeaders } from "better-auth/node";
import { and, arrayContains, arrayOverlaps, eq, isNull } from "drizzle-orm";
import type { Request } from "express";
import { AUTH_INSTANCE } from "./auth.tokens";
import { assertDashboardOrigin } from "./dashboard-origin";
import type { BetterAuthInstance } from "./better-auth";
import { session } from "./entities/session.schema";
import { user as userTable } from "./entities/user.schema";
import { AuthGroup, resolveAuthGroup } from "./types";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";

/** Deterministic id of an org's placeholder service account. */
const placeholderAccountId = (orgId: string) => `svc-${orgId}`;

/**
 * Whether to auto-provision a placeholder A&C service account for an org that
 * has none, so "Incarner" works on it.
 *
 * Since per-person access (modules/ac-access) replaced the shared A&C logins,
 * no org gets a real service account any more, so this placeholder IS how a BDI
 * acts as an organization, production included: set
 * IMPERSONATION_ALLOW_PLACEHOLDER=true there. It can never sign in (no Authentik
 * identity, no `account` row); it exists only as the effective user of an
 * impersonated request, with the real BDI recorded as `impersonatedBy`.
 * Still off in production unless explicitly enabled, so prod never mints auth
 * rows without someone deciding it should.
 */
const placeholderProvisioningEnabled = () =>
  process.env.NODE_ENV !== "production" || process.env.IMPERSONATION_ALLOW_PLACEHOLDER === "true";

class StartImpersonationDto {
  @IsString()
  @MinLength(1)
  userId!: string;
}

interface RealSession {
  realUserId: string;
  sessionId: string;
}

/**
 * Start / stop BDI impersonation. Impersonation state lives on the session row
 * (`session.impersonatedUserId`), set here and read live by the SessionGuard.
 *
 * Authorization is against the REAL cookie user (loaded via better-auth's
 * getSession), NOT `request.user` — under an active impersonation `request.user`
 * is the impersonated identity, so a `@RequireGrant`/`@AllowGroups(BDI)` guard
 * would wrongly reject the BDI's own stop/switch call. We resolve the real user
 * from the session cookie and check BDI here instead.
 */
@ApiTags("auth")
@ApiBearerAuth()
@Controller("impersonation")
export class ImpersonationController {
  constructor(
    @Inject(AUTH_INSTANCE) private readonly auth: BetterAuthInstance,
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
  ) {}

  @Get("users")
  @ApiOperation({ summary: "BDI: list users that can be impersonated (everyone except students)" })
  async listUsers(@Req() req: Request) {
    await this.requireBdiSession(req);

    // Only pull BDE-scope accounts; students (group `students`) are excluded —
    // they can't access the dashboard, so impersonating one is pointless.
    const rows = await this.db
      .select({
        id: userTable.id,
        name: userTable.name,
        email: userTable.email,
        groups: userTable.groups,
        orgId: userTable.orgId,
      })
      .from(userTable)
      .where(arrayOverlaps(userTable.groups, ["bdi", "bde", "a&c-account"]));

    return rows
      .map((u) => {
        const group = resolveAuthGroup(Array.isArray(u.groups) ? u.groups : []);
        return group && group !== AuthGroup.STUDENTS
          ? { id: u.id, name: u.name, email: u.email, group, orgId: u.orgId ?? null }
          : null;
      })
      .filter((u): u is NonNullable<typeof u> => u !== null)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  @Post("start")
  @ApiOperation({ summary: "BDI: start impersonating a user by id" })
  async start(@Req() req: Request, @Body() dto: StartImpersonationDto) {
    const real = await this.requireBdiSession(req);
    return this.beginImpersonation(real, dto.userId);
  }

  @Post("start-org/:orgId")
  @ApiOperation({ summary: "BDI: start impersonating an org's A&C service account" })
  async startOrg(@Req() req: Request, @Param("orgId") orgId: string) {
    const real = await this.requireBdiSession(req);

    let accountId = await this.resolveOrgServiceAccount(orgId);
    if (!accountId) {
      if (!placeholderProvisioningEnabled()) {
        throw new NotFoundException({
          code: "NO_SERVICE_ACCOUNT",
          message:
            "Aucun compte de service A&C n'est lié à cette organisation (s'est-il déjà connecté ?).",
        });
      }
      accountId = await this.provisionPlaceholderAccount(orgId);
    }

    return this.beginImpersonation(real, accountId);
  }

  /**
   * The id of the org's A&C service account. A real (Authentik-provisioned) one
   * can only be a leftover of the retired shared logins; it still wins over the
   * `svc-` placeholder while it exists. Returns null when the org has neither.
   */
  private async resolveOrgServiceAccount(orgId: string): Promise<string | null> {
    const accounts = await this.db
      .select({ id: userTable.id, createdAt: userTable.createdAt })
      .from(userTable)
      .where(and(eq(userTable.orgId, orgId), arrayContains(userTable.groups, ["a&c-account"])))
      .orderBy(userTable.createdAt);
    const placeholder = placeholderAccountId(orgId);
    const real = accounts.find((a) => a.id !== placeholder);
    if (real) return real.id;
    return accounts.length > 0 ? placeholder : null;
  }

  /**
   * Create (idempotently) a placeholder A&C service-account user row for an org,
   * so impersonation can be tested before real Authentik provisioning. It is a
   * real row (writes/audit/FKs behave exactly as production will), marked by a
   * deterministic `svc-<orgId>` id + a non-routable email; purge with
   * `DELETE FROM "user" WHERE id LIKE 'svc-%'`.
   */
  private async provisionPlaceholderAccount(orgId: string): Promise<string> {
    const [org] = await this.db
      .select({ name: organizations.name })
      .from(organizations)
      .where(and(eq(organizations.id, orgId), isNull(organizations.deletedAt)))
      .limit(1);
    if (!org) throw new NotFoundException("Organisation introuvable.");

    const id = placeholderAccountId(orgId);
    await this.db
      .insert(userTable)
      .values({
        id,
        name: `${org.name} (compte de service)`,
        email: `service+${orgId}@bde-insa-hdf.local`,
        emailVerified: true,
        groups: ["a&c-account"],
        orgId,
        // A position, never a person. SessionGuard would derive this on the
        // row's own first request, but a placeholder never makes one: it is only
        // ever read as an impersonation target, straight off this column.
        isRoleAccount: true,
      })
      .onConflictDoNothing();
    return id;
  }

  @Post("stop")
  @ApiOperation({ summary: "Stop impersonation on the current session" })
  async stop(@Req() req: Request) {
    this.assertTrustedOrigin(req);
    const result = await this.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!result?.session) throw new UnauthorizedException();
    await this.db
      .update(session)
      .set({ impersonatedUserId: null })
      .where(eq(session.id, result.session.id));
    return { ok: true };
  }

  /** Validate the target and write it onto the caller's session row. */
  private async beginImpersonation(real: RealSession, targetUserId: string) {
    if (targetUserId === real.realUserId) {
      throw new BadRequestException("Vous ne pouvez pas vous incarner vous-même.");
    }

    const [target] = await this.db
      .select({
        id: userTable.id,
        name: userTable.name,
        email: userTable.email,
        groups: userTable.groups,
        orgId: userTable.orgId,
      })
      .from(userTable)
      .where(eq(userTable.id, targetUserId))
      .limit(1);
    if (!target) throw new NotFoundException("Utilisateur introuvable.");

    const group = resolveAuthGroup(Array.isArray(target.groups) ? target.groups : []);
    if (!group) throw new BadRequestException("Cet utilisateur n'a aucun groupe reconnu.");
    if (group === AuthGroup.STUDENTS) {
      throw new BadRequestException("Les étudiants ne peuvent pas être incarnés.");
    }

    await this.db
      .update(session)
      .set({ impersonatedUserId: target.id })
      .where(eq(session.id, real.sessionId));

    return {
      ok: true,
      impersonating: {
        id: target.id,
        name: target.name,
        email: target.email,
        group,
        orgId: target.orgId ?? null,
      },
    };
  }

  /**
   * CSRF guard for these cookie-authenticated, state-changing endpoints. The
   * session cookie is SameSite=None (cross-site by design — dashboard and API
   * are different eTLD+1), so a forged cross-site POST would otherwise carry it.
   * better-auth's own origin check doesn't cover these custom Nest routes, so we
   * require the browser-set Origin to match the dashboard. Browsers always send
   * Origin on cross-origin POSTs and JS cannot forge it.
   */
  private assertTrustedOrigin(req: Request): void {
    assertDashboardOrigin(req);
  }

  /** Resolve the real cookie user and assert it is a BDI. */
  private async requireBdiSession(req: Request): Promise<RealSession> {
    this.assertTrustedOrigin(req);
    const result = await this.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!result?.user || !result.session) throw new UnauthorizedException();
    const groups = Array.isArray((result.user as { groups?: string[] }).groups)
      ? (result.user as { groups: string[] }).groups
      : [];
    if (resolveAuthGroup(groups) !== AuthGroup.BDI) {
      throw new ForbiddenException("Seule la BDI peut incarner un utilisateur.");
    }
    return { realUserId: result.user.id, sessionId: result.session.id };
  }
}
