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
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { BdePolesService } from "../services/bde-poles.service";
import { BdePoleMembersService } from "../services/bde-pole-members.service";
import { BdePoleListQueryDto, CreateBdePoleDto, UpdateBdePoleDto } from "../dto/bde-pole.dto";
import {
  CreateBdePoleMemberDto,
  UpdateBdePoleMemberDto,
  BdePoleMemberQueryDto,
} from "../dto/bde-pole-member.dto";

@ApiTags("bde")
@ApiBearerAuth()
@Controller("bde/poles")
@AllowGroups(AuthGroup.BDI)
export class BdePolesController {
  constructor(
    private readonly poles: BdePolesService,
    private readonly members: BdePoleMembersService,
  ) {}

  @Get()
  @ApiOperation({ summary: "List BDE pôles, filtered by archived status" })
  list(@Query() query: BdePoleListQueryDto) {
    return this.poles.list(query.status);
  }

  @Get(":id")
  @ApiOperation({ summary: "Get a single pôle" })
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.poles.findById(id);
  }

  @Post()
  @Audit({ entityType: "bde_pole" })
  @ApiOperation({ summary: "Create a pôle" })
  create(@Body() dto: CreateBdePoleDto, @CurrentUser() user: AuthenticatedUser) {
    return this.poles.create(dto, user.sub);
  }

  @Patch(":id")
  @Audit({ entityType: "bde_pole", idFrom: "param" })
  @ApiOperation({ summary: "Update a pôle" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateBdePoleDto) {
    return this.poles.update(id, dto);
  }

  @Delete(":id")
  @HttpCode(204)
  @Audit({ entityType: "bde_pole", action: "DELETE", idFrom: "param" })
  @ApiOperation({ summary: "Archive a pôle" })
  async archive(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.poles.archive(id, user.sub);
  }

  @Post(":id/restore")
  @Audit({ entityType: "bde_pole", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Restore an archived pôle" })
  restore(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.poles.restore(id, user.sub);
  }

  // ── Members ─────────────────────────────────────────────────

  @Get(":id/members")
  @ApiOperation({ summary: "List members of a pôle for a mandate year" })
  listMembers(@Param("id", ParseUUIDPipe) id: string, @Query() query: BdePoleMemberQueryDto) {
    return this.members.list(id, query.mandateYear);
  }

  @Post(":id/members")
  @Audit({ entityType: "bde_pole_member" })
  @ApiOperation({ summary: "Add a member to a pôle (by student ID)" })
  addMember(@Param("id", ParseUUIDPipe) id: string, @Body() dto: CreateBdePoleMemberDto) {
    return this.members.create(id, dto);
  }

  @Patch(":poleId/members/:memberId")
  @Audit({ entityType: "bde_pole_member", idFrom: "param", paramName: "memberId" })
  @ApiOperation({ summary: "Update a member's role" })
  updateMember(
    @Param("memberId", ParseUUIDPipe) memberId: string,
    @Body() dto: UpdateBdePoleMemberDto,
  ) {
    return this.members.updateRole(memberId, dto);
  }

  @Delete(":poleId/members/:memberId")
  @HttpCode(204)
  @Audit({
    entityType: "bde_pole_member",
    action: "DELETE",
    idFrom: "param",
    paramName: "memberId",
  })
  @ApiOperation({ summary: "Remove a member from a pôle" })
  async removeMember(@Param("memberId", ParseUUIDPipe) memberId: string) {
    await this.members.remove(memberId);
  }
}
