import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { RequireVerifiedStudent } from "@common/auth/decorators/require-verified-student.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { type AuthenticatedUser } from "@common/auth/types";
import { StudentsService } from "@modules/students/services/students.service";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { SubscriptionsService } from "../services/subscriptions.service";
import { SetSubscriptionsDto, SubscribeDto } from "../dto/subscription.dto";

/**
 * Student self-service A&C subscriptions (mobile onboarding + settings). The
 * student's row id is resolved from the better-auth session; only active
 * CLUB/ASSOCIATION orgs (the A&C directory) are subscribable.
 */
@ApiTags("subscriptions")
@ApiBearerAuth()
@Controller("me/subscriptions")
export class MeSubscriptionsController {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly students: StudentsService,
    private readonly orgs: OrganizationsService,
  ) {}

  private async requireStudentId(user: AuthenticatedUser): Promise<string> {
    const id = await this.students.findIdByAuthUser(user.sub);
    if (!id) throw new NotFoundException("Aucun profil étudiant n'est lié à ce compte.");
    return id;
  }

  /** The set of org ids a student is allowed to subscribe to (active A&C). */
  private async subscribableOrgIds(): Promise<Set<string>> {
    const dir = await this.orgs.listAcDirectory();
    return new Set(dir.map((o) => o.id));
  }

  @Get()
  @AllowStudents()
  @ApiOperation({ summary: "List the A&C org ids this student is subscribed to" })
  async list(@CurrentUser() user: AuthenticatedUser): Promise<{ orgIds: string[] }> {
    const studentId = await this.requireStudentId(user);
    return { orgIds: await this.subscriptions.listOrgIdsForStudent(studentId) };
  }

  @Put()
  @RequireVerifiedStudent()
  @AllowStudents()
  @ApiOperation({ summary: "Replace the full set of subscriptions (onboarding bulk save)" })
  async set(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SetSubscriptionsDto,
  ): Promise<{ orgIds: string[] }> {
    const studentId = await this.requireStudentId(user);
    const allowed = await this.subscribableOrgIds();
    const orgIds = dto.orgIds.filter((id) => allowed.has(id));
    await this.subscriptions.setSubscriptions(studentId, orgIds);
    return { orgIds: await this.subscriptions.listOrgIdsForStudent(studentId) };
  }

  @Post()
  @RequireVerifiedStudent()
  @AllowStudents()
  @ApiOperation({ summary: "Subscribe to one A&C org" })
  async subscribe(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SubscribeDto,
  ): Promise<{ ok: true }> {
    const studentId = await this.requireStudentId(user);
    const allowed = await this.subscribableOrgIds();
    if (!allowed.has(dto.orgId)) {
      throw new BadRequestException("Cette organisation n'est pas un club ou une association.");
    }
    await this.subscriptions.subscribe(studentId, dto.orgId);
    return { ok: true };
  }

  @Delete(":orgId")
  @AllowStudents()
  @ApiOperation({ summary: "Unsubscribe from one A&C org" })
  async unsubscribe(
    @CurrentUser() user: AuthenticatedUser,
    @Param("orgId", ParseUUIDPipe) orgId: string,
  ): Promise<{ ok: true }> {
    const studentId = await this.requireStudentId(user);
    await this.subscriptions.unsubscribe(studentId, orgId);
    return { ok: true };
  }
}
