import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  Inject,
  Post,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { IsOptional, IsUUID } from "class-validator";
import { fromNodeHeaders } from "better-auth/node";
import { eq } from "drizzle-orm";
import type { Request } from "express";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { AcAccessService } from "@modules/ac-access/services/ac-access.service";
import { AUTH_INSTANCE } from "./auth.tokens";
import type { BetterAuthInstance } from "./better-auth";
import { assertDashboardOrigin } from "./dashboard-origin";
import { session } from "./entities/session.schema";
import { AllowStudents } from "./decorators/allow-students.decorator";
import { CurrentUser } from "./decorators/current-user.decorator";
import { isImpersonating, type AuthenticatedUser } from "./types";

class ActingOrgDto {
  /** The org to act for, or null to go back to acting as yourself. */
  @IsOptional()
  @IsUUID()
  orgId?: string | null;
}

/**
 * Which A&C this dashboard SESSION acts for (modules/ac-access).
 *
 * Owns the write to `session.actingOrgId`, the way ImpersonationController owns
 * `impersonatedUserId`; SessionGuard reads it back and re-validates it on every
 * request. The route is dashboard-only (`assertDashboardOrigin`), so the same
 * person's mobile session can never be switched into an organization.
 *
 * `@AllowStudents()` because most people using this are students: a student is
 * only admitted to the dashboard once they act for an org, and this is how they
 * start. No `@AllowGroups`, so every login reaches it and each route checks who
 * may do what itself. That also makes the route person-facing to the charter
 * write block, which skips fail-open routes: switching away from a blocked org
 * is a POST made AS that org, and must never be refused.
 */
@ApiTags("auth")
@ApiBearerAuth()
@Controller("me")
export class ActingOrgController {
  constructor(
    @Inject(AUTH_INSTANCE) private readonly auth: BetterAuthInstance,
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly access: AcAccessService,
  ) {}

  @Post("acting-org")
  @HttpCode(200)
  @AllowStudents()
  @ApiOperation({ summary: "Act for one of your A&Cs on this dashboard session, or stop" })
  async setActingOrg(
    @Req() req: Request,
    @Body() dto: ActingOrgDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<{ orgId: string | null }> {
    const sessionId = await this.dashboardSessionId(req);
    if (isImpersonating(user)) {
      throw new BadRequestException("Arrête d'abord l'incarnation.");
    }
    if (user.isRoleAccount) {
      throw new ForbiddenException("Ce compte est déjà rattaché à son organisation.");
    }
    const orgId = dto.orgId ?? null;
    if (orgId && !(await this.access.canActFor(user.sub, orgId))) {
      throw new ForbiddenException("Tu n'as pas accès à cette organisation.");
    }
    await this.db.update(session).set({ actingOrgId: orgId }).where(eq(session.id, sessionId));
    return { orgId };
  }

  private async dashboardSessionId(req: Request): Promise<string> {
    assertDashboardOrigin(req);
    const result = await this.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!result?.session) throw new UnauthorizedException();
    return result.session.id;
  }
}
