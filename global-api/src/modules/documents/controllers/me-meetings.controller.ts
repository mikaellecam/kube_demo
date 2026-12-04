import { Controller, Get } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { type AuthenticatedUser } from "@common/auth/types";
import { StudentsService } from "@modules/students/services/students.service";
import { AcAssembliesService } from "../services/ac-assemblies.service";
import type { MyMeetingDto } from "../dto/ac-assembly.dto";

/**
 * The réunions of the student's own assos and clubs, for the mobile EDT.
 * Scoped to the caller entirely server side (`AcAssembliesService.listForStudent`);
 * an account with no linked student simply has none.
 */
@ApiTags("documents / me")
@ApiBearerAuth()
@Controller("me/meetings")
export class MeMeetingsController {
  constructor(
    private readonly assemblies: AcAssembliesService,
    private readonly students: StudentsService,
  ) {}

  @Get()
  @AllowStudents()
  @ApiOperation({ summary: "Upcoming meetings of the orgs the caller is a member of" })
  async list(@CurrentUser() user: AuthenticatedUser): Promise<MyMeetingDto[]> {
    const studentId = await this.students.findIdByAuthUser(user.sub);
    return studentId ? this.assemblies.listForStudent(studentId) : [];
  }
}
