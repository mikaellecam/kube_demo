import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import {
  resolveMutationScope,
  resolveTargetOrg,
} from "@modules/rosters/controllers/rosters.controller";
import { AcAssembliesService } from "../services/ac-assemblies.service";
import { AcAttendanceService } from "../services/ac-attendance.service";
import { AcQuorumRulesService } from "../services/ac-quorum-rules.service";
import {
  ASSEMBLY_KINDS,
  AcAssemblyQueryDto,
  CreateAcAssemblyDto,
  UpdateAcAssemblyDto,
  type AssemblyKind,
} from "../dto/ac-assembly.dto";
import { RecordAttendanceDto } from "../dto/ac-attendance.dto";
import { UpsertQuorumRuleDto } from "../dto/ac-quorum-rule.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

/**
 * An A&C's meetings (AGO, AGE, AGM, CA, bureau, pôle), their feuille de présence
 * and the org's quorum rules.
 *
 * Internal to the association: never published to students, never moderated by
 * the BDE, and deliberately not the platform `events` table.
 *
 * Route order matters. Every fixed segment is declared before the `:id` route of
 * the same verb, or ParseUUIDPipe rejects "quorum-rules" as an invalid uuid with
 * a bodyless 400. None of the new writes carries
 * `@AllowWhileCharterBlocked()`: recording a meeting is not the way out of a
 * charter block, and it is symmetrical with POST /my-org/documents, which stays
 * blocked too.
 */
@ApiTags("documents / my-org")
@ApiBearerAuth()
@Controller("my-org/assemblies")
@AllowGroups(AuthGroup.BDI, AuthGroup.AC_ACCOUNT)
@AcModule("organisation")
export class MyOrgAssembliesController {
  constructor(
    private readonly assemblies: AcAssembliesService,
    private readonly attendance: AcAttendanceService,
    private readonly quorumRules: AcQuorumRulesService,
  ) {}

  @Get()
  @ApiOperation({ summary: "List this organization's assemblées" })
  list(@Query() query: AcAssemblyQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.assemblies.list(resolveTargetOrg(user, query.orgId), query);
  }

  @Get("quorum-rules")
  @ApiOperation({ summary: "This organization's default quorum per kind of meeting" })
  listQuorumRules(@Query() query: AcAssemblyQueryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.quorumRules.list(resolveTargetOrg(user, query.orgId));
  }

  @Get(":id")
  @ApiOperation({ summary: "One meeting" })
  detail(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.assemblies.detail(id, resolveMutationScope(user));
  }

  @Get(":id/attendance")
  @ApiOperation({ summary: "Feuille de présence and the quorum it produces" })
  attendanceSheet(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.attendance.sheet(id, resolveMutationScope(user));
  }

  @Post()
  @Audit({ entityType: "ac_assembly" })
  @ApiOperation({ summary: "Record an assemblée" })
  create(
    @Body() dto: CreateAcAssemblyDto,
    @Query() query: AcAssemblyQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.assemblies.create(resolveTargetOrg(user, query.orgId), dto);
  }

  @Put("quorum-rules/:kind")
  @Audit({ entityType: "ac_quorum_rule", action: "UPDATE", singleton: true })
  @ApiOperation({ summary: "Set the default quorum for a kind of meeting" })
  setQuorumRule(
    @Param("kind") kind: string,
    @Body() dto: UpsertQuorumRuleDto,
    @Query() query: AcAssemblyQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quorumRules.upsert(resolveTargetOrg(user, query.orgId), this.parseKind(kind), dto);
  }

  @Put(":id/attendance")
  @Audit({ entityType: "ac_assembly_attendance", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Record the whole feuille de présence" })
  recordAttendance(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: RecordAttendanceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.attendance.record(id, dto, resolveMutationScope(user), user.sub);
  }

  @Patch(":id")
  @Audit({ entityType: "ac_assembly", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Amend an assemblée" })
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateAcAssemblyDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.assemblies.update(id, dto, resolveMutationScope(user));
  }

  @Delete(":id")
  @AllowWhileCharterBlocked()
  @Audit({ entityType: "ac_assembly", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Archive an assemblée" })
  archive(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.assemblies.archive(id, resolveMutationScope(user));
  }

  @Delete("quorum-rules/:kind")
  @Audit({ entityType: "ac_quorum_rule", action: "DELETE", singleton: true })
  @ApiOperation({ summary: "Drop the default quorum for a kind of meeting" })
  removeQuorumRule(
    @Param("kind") kind: string,
    @Query() query: AcAssemblyQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quorumRules.remove(resolveTargetOrg(user, query.orgId), this.parseKind(kind));
  }

  /** `kind` is a path segment, so it is validated here rather than by a DTO. */
  private parseKind(kind: string): AssemblyKind {
    if (!(ASSEMBLY_KINDS as readonly string[]).includes(kind)) {
      throw new BadRequestException(`Type de réunion inconnu: ${kind}`);
    }
    return kind as AssemblyKind;
  }
}
