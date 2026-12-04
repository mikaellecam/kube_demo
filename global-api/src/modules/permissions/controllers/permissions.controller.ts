import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { BdiOnly } from "@common/auth/decorators/bdi-only.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { AuditService } from "@common/audit/audit.service";
import { AccountFlagsService } from "@common/auth/account-flags.service";
import { PermissionsService } from "../services/permissions.service";
import { SetFullAccessDto, UpsertGrantDto } from "../dto/permission.dto";

class ResetConfirmationDto {
  /** Must be the literal "RESET" — see V0 §4.5. */
  confirmation!: string;
}

@ApiTags("permissions")
@ApiBearerAuth()
@Controller("permissions")
@AllowGroups(AuthGroup.BDI)
@BdiOnly()
export class PermissionsController {
  constructor(
    private readonly perms: PermissionsService,
    private readonly accountFlags: AccountFlagsService,
    private readonly audit: AuditService,
  ) {}

  @Get("users")
  @ApiOperation({ summary: "List users with their current grants" })
  listUsers() {
    return this.perms.listUsers();
  }

  @Get()
  @ApiOperation({ summary: "List grants (optionally filter by user)" })
  async list(@Query("userId") userId?: string) {
    if (!userId) {
      const all = await this.perms.listUsers();
      return all.flatMap((u) =>
        u.grants.map((g) => ({ userId: u.id, module: g.module, level: g.level })),
      );
    }
    const grants = await this.perms.loadGrantsForUser(userId);
    return grants.map((g) => ({ userId, module: g.module, level: g.level }));
  }

  @Post()
  @ApiOperation({ summary: "Upsert a grant for a user (read | write)" })
  async upsert(@Body() dto: UpsertGrantDto, @CurrentUser() actor: AuthenticatedUser) {
    const result = await this.perms.upsertGrant(dto, actor.sub);
    await this.audit.record({
      userId: actor.sub,
      entityType: "permission_grant",
      entityId: dto.userId,
      action: "UPDATE",
      changes: { module: dto.module, level: dto.level },
    });
    return result;
  }

  @Put("full-access")
  @ApiOperation({
    summary: "Grant or revoke 'Accès complet (bureau)' on a BDE staff login",
    description:
      "App-side BDI-equivalent access, without the Authentik bdi group. Refused on bdi, A&C and student logins.",
  })
  async setFullAccess(@Body() dto: SetFullAccessDto, @CurrentUser() actor: AuthenticatedUser) {
    const result = await this.accountFlags.setFullAccess(dto.userId, dto.enabled);
    await this.audit.record({
      userId: actor.sub,
      // Its own entity type rather than "permission_grant": this is the one
      // thing a passation review needs to pull up in ten seconds. targetEmail
      // because entityId is an opaque Authentik id nobody can read.
      entityType: "permission_full_access",
      entityId: dto.userId,
      action: "UPDATE",
      changes: { fullAccess: dto.enabled, targetEmail: result.email },
    });
    return result;
  }

  @Delete(":userId/:module")
  @HttpCode(204)
  @ApiOperation({ summary: "Revoke a single grant" })
  async revoke(
    @Param("userId") userId: string,
    @Param("module") module: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    await this.perms.revokeGrant(userId, module);
    await this.audit.record({
      userId: actor.sub,
      entityType: "permission_grant",
      entityId: userId,
      action: "DELETE",
      changes: { module },
    });
  }

  @Post("reset")
  @ApiOperation({
    summary: "Annual reset — clears the entire grants table and every full-access switch",
  })
  async reset(@Body() body: ResetConfirmationDto, @CurrentUser() actor: AuthenticatedUser) {
    if (body.confirmation !== "RESET") {
      throw new BadRequestException("confirmation must be the literal 'RESET'");
    }
    // Flags first, grants second. If the process dies between the two, the
    // state left behind is "the powerful thing is gone, the weak thing
    // survives", never the reverse.
    const clearedFullAccess = await this.accountFlags.clearAllFullAccess();
    const result = await this.perms.resetAll();
    await this.audit.record({
      userId: actor.sub,
      entityType: "permission_grant",
      entityId: actor.sub,
      action: "DELETE",
      changes: {
        reset: true,
        deleted: result.deleted,
        fullAccessCleared: clearedFullAccess.map((u) => u.email),
      },
    });
    return { ...result, fullAccessCleared: clearedFullAccess.length };
  }
}
