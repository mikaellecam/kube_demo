import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { resolveTargetOrg } from "@modules/rosters/controllers/rosters.controller";
import { AcStructureService } from "../services/ac-structure.service";
import {
  CreateAcPoleDto,
  CreateAcRoleDto,
  ReorderDto,
  UpdateAcPoleDto,
  UpdateAcRoleDto,
} from "../dto/ac-structure.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * An organization's own catalogue of roles and pôles.
 *
 * A&C-facing, so no `@RequireGrant`: AC_ACCOUNT bypasses GrantGuard entirely and
 * adding one would only drag every route into the reachability inventory in
 * grant-coverage.spec.ts. `@AllowGroups` is what actually decides reachability
 * here, and GroupsGuard fails open without it.
 *
 * None of these routes carries `@AllowWhileCharterBlocked()`. Editing the
 * catalogue is not on the path out of a charter block; naming a président is,
 * and that lives on the roster controller.
 */
@ApiTags("my-org")
@ApiBearerAuth()
@Controller("my-org/structure")
@AllowGroups(AuthGroup.BDI, AuthGroup.AC_ACCOUNT)
@AcModule("organisation")
export class MyOrgStructureController {
  constructor(private readonly structure: AcStructureService) {}

  @Get()
  @ApiOperation({ summary: "The org's roles and pôles, with how many people hold each" })
  list(@Query("orgId") orgIdQuery: string | undefined, @CurrentUser() user: AuthenticatedUser) {
    return this.structure.listCatalogue(resolveTargetOrg(user, orgIdQuery));
  }

  @Post("roles")
  @Audit({ entityType: "ac_role" })
  createRole(
    @Query("orgId") orgIdQuery: string | undefined,
    @Body() dto: CreateAcRoleDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.structure.createRole(resolveTargetOrg(user, orgIdQuery), dto);
  }

  @Put("roles/order")
  @Audit({ entityType: "ac_role", action: "UPDATE", singleton: true })
  reorderRoles(
    @Query("orgId") orgIdQuery: string | undefined,
    @Query("scope") scope: "BUREAU" | "POLE",
    @Body() dto: ReorderDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.structure.reorderRoles(
      resolveTargetOrg(user, orgIdQuery),
      scope === "POLE" ? "POLE" : "BUREAU",
      dto.ids,
    );
  }

  @Post("roles/reset")
  @ApiOperation({ summary: "Re-add any missing default role. Idempotent." })
  @Audit({ entityType: "ac_role", action: "CREATE", singleton: true })
  resetRoles(
    @Query("orgId") orgIdQuery: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.structure.ensureDefaultRoles(resolveTargetOrg(user, orgIdQuery));
  }

  @Patch("roles/:id")
  @Audit({ entityType: "ac_role", idFrom: "param" })
  updateRole(
    @Param("id", ParseUUIDPipe) id: string,
    @Query("orgId") orgIdQuery: string | undefined,
    @Body() dto: UpdateAcRoleDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.structure.updateRole(resolveTargetOrg(user, orgIdQuery), id, dto);
  }

  @Delete("roles/:id")
  @HttpCode(204)
  @Audit({ entityType: "ac_role", action: "DELETE", idFrom: "param" })
  async archiveRole(
    @Param("id", ParseUUIDPipe) id: string,
    @Query("orgId") orgIdQuery: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.structure.archiveRole(resolveTargetOrg(user, orgIdQuery), id);
  }

  @Post("poles")
  @Audit({ entityType: "ac_pole" })
  createPole(
    @Query("orgId") orgIdQuery: string | undefined,
    @Body() dto: CreateAcPoleDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.structure.createPole(resolveTargetOrg(user, orgIdQuery), dto);
  }

  /**
   * Kept without a client on purpose.
   *
   * Pôle order stopped being drag-editable when creation and editing moved onto
   * the organigramme's own cards; column order is now creation order, which
   * reads fine for a structured card directory. This is what an actual visual
   * org chart would need on the day one is built, and `ac_poles.sort_order`
   * already drives the columns, so the capability is worth keeping rather than
   * re-deriving. The rôle catalogue's counterpart below IS wired, from /mes-roles.
   */
  @Put("poles/order")
  @Audit({ entityType: "ac_pole", action: "UPDATE", singleton: true })
  reorderPoles(
    @Query("orgId") orgIdQuery: string | undefined,
    @Body() dto: ReorderDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.structure.reorderPoles(resolveTargetOrg(user, orgIdQuery), dto.ids);
  }

  @Patch("poles/:id")
  @Audit({ entityType: "ac_pole", idFrom: "param" })
  updatePole(
    @Param("id", ParseUUIDPipe) id: string,
    @Query("orgId") orgIdQuery: string | undefined,
    @Body() dto: UpdateAcPoleDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.structure.updatePole(resolveTargetOrg(user, orgIdQuery), id, dto);
  }

  @Delete("poles/:id")
  @Audit({ entityType: "ac_pole", action: "DELETE", idFrom: "param" })
  @ApiOperation({
    summary: "Retire a pôle. ?releaseMembers=true drops its members' assignments first.",
  })
  archivePole(
    @Param("id", ParseUUIDPipe) id: string,
    @Query("orgId") orgIdQuery: string | undefined,
    @Query("releaseMembers") releaseMembers: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.structure.archivePole(
      resolveTargetOrg(user, orgIdQuery),
      id,
      releaseMembers === "true",
    );
  }
}
