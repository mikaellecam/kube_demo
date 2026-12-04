import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";
import { desc, eq, sql } from "drizzle-orm";
import { AllowGroups } from "./decorators/groups.decorator";
import { BdiOnly } from "./decorators/bdi-only.decorator";
import { CurrentUser } from "./decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "./types";
import { session } from "./entities/session.schema";
import { verification } from "./entities/verification.schema";
import { mobileDevicePrefix } from "./better-auth";
import { user as userTable } from "./entities/user.schema";
import { Audit } from "@common/audit/audit.decorator";
import { AuditService } from "@common/audit/audit.service";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";

class DisableUserDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/**
 * Offboarding controls. BDI only.
 *
 * These exist because nothing else revokes access. A user's groups are written
 * once, at sign-in, and never re-read from Authentik; better-auth slides a
 * session's `expiresAt` forward on activity, so a session belonging to someone
 * who keeps opening the app never expires. Removing them from a group — or
 * disabling their Authentik account outright — therefore has no effect on the
 * session they already hold. Before this, the only remedy was hand-written SQL.
 *
 * Two separate actions, because they answer different questions:
 *  - `disable` is the durable one. It sets `user.disabledAt`, which the
 *    SessionGuard checks live on every request, so it also prevents signing
 *    back in. This is what you want for someone leaving.
 *  - `sessions` (revoke) only drops the rows. Use it to boot a stolen or
 *    forgotten session while leaving the account usable.
 *
 * `disable` performs both, since leaving an offboarded user's sessions in place
 * serves no purpose.
 */
@ApiTags("auth")
@ApiBearerAuth()
@Controller("admin/users")
@AllowGroups(AuthGroup.BDI)
@BdiOnly()
export class AdminUsersController {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @ApiOperation({ summary: "BDI: list accounts with their disabled state and session count" })
  async list() {
    const users = await this.db
      .select({
        id: userTable.id,
        name: userTable.name,
        email: userTable.email,
        groups: userTable.groups,
        orgId: userTable.orgId,
        disabledAt: userTable.disabledAt,
        createdAt: userTable.createdAt,
      })
      .from(userTable)
      .orderBy(desc(userTable.createdAt));

    const sessions = await this.db
      .select({ userId: session.userId, expiresAt: session.expiresAt })
      .from(session);
    const now = new Date();
    const active = new Map<string, number>();
    for (const s of sessions) {
      if (s.expiresAt > now) active.set(s.userId, (active.get(s.userId) ?? 0) + 1);
    }

    return users.map((u) => ({ ...u, activeSessions: active.get(u.id) ?? 0 }));
  }

  @Post(":id/disable")
  @Audit({ entityType: "user", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "BDI: disable an account and drop all of its sessions" })
  async disable(
    @Param("id") id: string,
    @Body() dto: DisableUserDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    if (id === actor.sub) {
      throw new BadRequestException("Vous ne pouvez pas désactiver votre propre compte.");
    }
    const target = await this.requireUser(id);
    if (target.disabledAt) {
      return { ok: true, alreadyDisabled: true, revokedSessions: 0 };
    }

    const disabledAt = new Date();
    await this.db.update(userTable).set({ disabledAt }).where(eq(userTable.id, id));
    const revoked = await this.dropSessions(id);

    await this.audit.record({
      userId: actor.sub,
      entityType: "user",
      entityId: id,
      action: "UPDATE",
      changes: {
        disabledAt: disabledAt.toISOString(),
        revokedSessions: revoked,
        reason: dto.reason,
      },
    });
    return { ok: true, disabledAt, revokedSessions: revoked };
  }

  @Post(":id/enable")
  @Audit({ entityType: "user", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "BDI: re-enable a disabled account" })
  async enable(@Param("id") id: string, @CurrentUser() actor: AuthenticatedUser) {
    await this.requireUser(id);
    await this.db.update(userTable).set({ disabledAt: null }).where(eq(userTable.id, id));
    await this.audit.record({
      userId: actor.sub,
      entityType: "user",
      entityId: id,
      action: "UPDATE",
      changes: { disabledAt: null },
    });
    return { ok: true };
  }

  @Delete(":id/sessions")
  @HttpCode(200)
  @Audit({ entityType: "user", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "BDI: revoke every session for an account, without disabling it" })
  async revokeSessions(@Param("id") id: string, @CurrentUser() actor: AuthenticatedUser) {
    await this.requireUser(id);
    const revoked = await this.dropSessions(id);
    await this.audit.record({
      userId: actor.sub,
      entityType: "user",
      entityId: id,
      action: "UPDATE",
      changes: { revokedSessions: revoked },
    });
    return { ok: true, revokedSessions: revoked };
  }

  /**
   * Delete every session row for a user, and the mobile app's biometric device
   * credentials with them: otherwise a phone could mint itself a new session
   * from one (`mobileDeviceLogin` in better-auth.ts).
   *
   * NOTE: with the production cookie cache enabled, better-auth can answer
   * `getSession` from the signed cookie for up to 5 minutes without consulting
   * these rows, so deletion alone is not instantaneous. `disabledAt` is what
   * makes revocation immediate — which is why `disable` does both.
   */
  private async dropSessions(userId: string): Promise<number> {
    // starts_with, not LIKE: an id holding `_` or `%` must not widen the match.
    await this.db
      .delete(verification)
      .where(sql`starts_with(${verification.identifier}, ${mobileDevicePrefix(userId)})`);
    const rows = await this.db
      .delete(session)
      .where(eq(session.userId, userId))
      .returning({ id: session.id });
    return rows.length;
  }

  private async requireUser(id: string) {
    const [row] = await this.db
      .select({ id: userTable.id, disabledAt: userTable.disabledAt })
      .from(userTable)
      .where(eq(userTable.id, id))
      .limit(1);
    if (!row) throw new NotFoundException("Utilisateur introuvable.");
    return row;
  }
}
