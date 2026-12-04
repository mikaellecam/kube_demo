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
import { Audit } from "@common/audit/audit.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { ThrottleDirectory } from "@common/throttler/throttling";
import { StudentsService } from "../services/students.service";
import { StudentDuplicatesService } from "../services/student-duplicates.service";
import {
  CreateStudentDto,
  DismissDuplicateDto,
  StudentClaimDto,
  StudentMergeDto,
  StudentQueryDto,
  StudentSearchDto,
  UpdateStudentDto,
  toStudentSummary,
  type StudentSummary,
} from "../dto/student.dto";

@ApiTags("students")
@ApiBearerAuth()
@Controller("students")
// BDI-only by default, and that default is load-bearing: `GET /students` and
// `GET /students/:id` return FULL student rows — phone, matricule, birthDate,
// notes — and the mutations below rewrite the canonical person table. Only the
// typeahead is opened per-method, because it returns the trimmed StudentSummary
// (see toStudentSummary) rather than a row. Same shape as the filieres
// controller: restrictive class, one widened read.
@AllowGroups(AuthGroup.BDI)
export class StudentsController {
  constructor(
    private readonly students: StudentsService,
    private readonly duplicatesService: StudentDuplicatesService,
  ) {}

  @Get()
  @ApiOperation({ summary: "Paginated list of students with optional search/filters" })
  list(@Query() query: StudentQueryDto) {
    return this.students.list(query);
  }

  @Post("search")
  @AllowWhileCharterBlocked()
  @HttpCode(200)
  // BDE staff are in because the cotisation stand needs to find the person who is
  // paying, and the register is open to whoever is holding the permanence. They
  // get this route and NOT `GET /students`: the summary carries no phone,
  // matricule, birthDate or notes, and there is no pagination to walk.
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.AC_ACCOUNT)
  // Tight tier: this returns other students' names and institutional emails, and
  // is reachable by a club's shared service account and now by every BDE login,
  // so the scrape budget matters more, not less. The default 300/min is a scrape
  // budget rather than a typeahead one — see ThrottleDirectory, whose per-minute
  // ceiling is unchanged.
  @ThrottleDirectory()
  @ApiOperation({
    summary:
      "Typeahead: up to 8 students matching the query (email prefix or name). " +
      "Open to BDE staff (cotisation stand) and A&C accounts (link-only roster add); " +
      "returns a trimmed, PII-safe summary.",
  })
  async search(@Body() dto: StudentSearchDto): Promise<StudentSummary[]> {
    const rows = await this.students.search(dto);
    return rows.map((r) => toStudentSummary(r, r.isClaimed));
  }

  /**
   * Declared BEFORE `@Get(":id")` on purpose. Nest matches in declaration order,
   * so a fixed segment placed after a parameterised one is swallowed by it and
   * ParseUUIDPipe rejects "duplicates" as an invalid uuid, with a 400 and an
   * empty body.
   */
  @Get("duplicates")
  @ApiOperation({
    summary: "Unclaimed ghosts that look like an account somebody has since created",
  })
  duplicates() {
    return this.duplicatesService.list();
  }

  @Post("duplicates/dismiss")
  @HttpCode(204)
  @Audit({ entityType: "student_duplicate_dismissal" })
  @ApiOperation({ summary: "Record that a suggested pair is two different people" })
  async dismissDuplicate(@Body() dto: DismissDuplicateDto, @CurrentUser() user: AuthenticatedUser) {
    await this.duplicatesService.dismiss(dto.keepId, dto.ghostId, user.sub);
  }

  @Get(":id")
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.students.findById(id);
  }

  @Post()
  @Audit({ entityType: "student" })
  create(@Body() dto: CreateStudentDto, @CurrentUser() actor: AuthenticatedUser) {
    return this.students.create(dto, actor.sub);
  }

  @Patch(":id")
  @Audit({ entityType: "student", idFrom: "param" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateStudentDto) {
    return this.students.update(id, dto);
  }

  @Delete(":id")
  @HttpCode(204)
  @Audit({ entityType: "student", action: "DELETE", idFrom: "param" })
  async archive(@Param("id", ParseUUIDPipe) id: string) {
    await this.students.archive(id);
  }

  @Patch(":id/unlink-bde")
  @Audit({ entityType: "student", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Clear bdeEmail from a student (mandate rotation)" })
  unlinkBde(@Param("id", ParseUUIDPipe) id: string) {
    return this.students.unlinkBdeEmail(id);
  }

  @Post(":keepId/merge")
  @ApiOperation({ summary: "Merge several student rows into the keeper (BDI only)" })
  merge(
    @Param("keepId", ParseUUIDPipe) keepId: string,
    @Body() dto: StudentMergeDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.students.merge(keepId, dto.mergeIds, actor.sub);
  }

  @Get(":id/identities")
  @ApiOperation({ summary: "The logins that can sign in as this person" })
  listIdentities(@Param("id", ParseUUIDPipe) id: string) {
    return this.students.listIdentities(id);
  }

  @Post(":id/claim")
  @ApiOperation({ summary: "Manually attach a better-auth login to this person (BDI)" })
  claim(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: StudentClaimDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.students.claim(id, dto.userId, actor.sub);
  }

  @Delete(":id/identities/:identityId")
  @ApiOperation({ summary: "Revoke one login's link to this person (BDI)" })
  async unlinkIdentity(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("identityId", ParseUUIDPipe) identityId: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    await this.students.unlinkIdentity(id, identityId, actor.sub);
    return { ok: true };
  }
}
