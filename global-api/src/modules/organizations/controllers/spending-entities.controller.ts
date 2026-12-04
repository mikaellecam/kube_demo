import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, GrantLevel, effectiveOrgId, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { SpendingEntitiesService } from "../services/spending-entities.service";
import {
  CreateSpendingEntityDto,
  SpendingEntityQueryDto,
  UpdateSpendingEntityDto,
} from "../dto/spending-entity.dto";

/**
 * Reads are open to any authenticated user (the dashboard uses the list for
 * select widgets across multiple roles). Writes require the treasury:write
 * grant — BDI bypasses the grant check, and treasurers with the grant can
 * also create/edit/archive event-level entities like "WEI" or "Concerts".
 *
 * The per-route `@AllowGroups(BDI, BDE_STAFF)` on the four writes is load-bearing,
 * not redundant with the grant: AC_ACCOUNT bypasses the GrantGuard entirely (it
 * holds no grants by design — see `grant.guard.ts`), and the class admits it so the
 * A&C treasury page can read the list. Without the override a club could edit the
 * BDE's whole reporting axis.
 */
@ApiTags("spending-entities")
@ApiBearerAuth()
@Controller("spending-entities")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.AC_ACCOUNT)
export class SpendingEntitiesController {
  constructor(private readonly entities: SpendingEntitiesService) {}

  /**
   * An A&C sees its OWN lines; everyone else sees all of them.
   *
   * Same rule as every other A&C read: the org comes from the session, never
   * from the query. The BDE still sees every org's lines, including the ones an
   * organization created for itself, which is the point: a line is an analytic
   * label, and knowing one called "Gala" exists is not the same as seeing what
   * was spent on it, which stays behind `transactions.owner_org_id`.
   */
  @Get()
  @ApiOperation({ summary: "List spending entities" })
  list(@Query() query: SpendingEntityQueryDto, @CurrentUser() user: AuthenticatedUser) {
    const orgId = user.group === AuthGroup.AC_ACCOUNT ? effectiveOrgId(user) : null;
    if (orgId) {
      return this.entities.list({ ...query, parentOrgId: orgId });
    }
    return this.entities.list(query);
  }

  @Get(":id")
  async findOne(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    const entity = await this.entities.findById(id);
    // Scoped exactly as `list` above is. Reading one by id was the way around it:
    // an A&C could walk any other org's (or the BDE's) analytic lines by id.
    const orgId = user.group === AuthGroup.AC_ACCOUNT ? effectiveOrgId(user) : null;
    if (orgId && entity.parentOrgId !== orgId) {
      throw new NotFoundException("Entité de dépense introuvable");
    }
    return entity;
  }

  @Post()
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "spending_entity" })
  create(@Body() dto: CreateSpendingEntityDto) {
    return this.entities.create(dto);
  }

  @Patch(":id")
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "spending_entity", idFrom: "param" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateSpendingEntityDto) {
    return this.entities.update(id, dto);
  }

  @Delete(":id")
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
  @RequireGrant("treasury", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "spending_entity", action: "DELETE", idFrom: "param" })
  async archive(@Param("id", ParseUUIDPipe) id: string) {
    await this.entities.archive(id);
  }

  @Delete(":id/permanent")
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
  @RequireGrant("treasury", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "spending_entity", action: "DELETE", idFrom: "param" })
  @ApiOperation({
    summary: "Hard-delete an EVENT/AD_HOC entity. Refuses if transactions/budgets reference it.",
  })
  async permanentDelete(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.entities.permanentDelete(id, user.sub);
  }
}
