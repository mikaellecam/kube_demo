import { Body, Controller, Get, Post, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowWhileCharterBlocked } from "@common/auth/decorators/allow-while-charter-blocked.decorator";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { RequireVerifiedStudent } from "@common/auth/decorators/require-verified-student.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { MemberCardService } from "../services/member-card.service";
import { MemberCardRateGuard } from "../member-card-rate.guard";
import { ScanRequestDto } from "../dto/member-card.dto";
import { AcModule } from "@common/auth/decorators/ac-module.decorator";

@ApiTags("member-card")
@ApiBearerAuth()
@Controller("member-card")
@UseGuards(MemberCardRateGuard)
export class MemberCardController {
  constructor(private readonly service: MemberCardService) {}

  @Get("token")
  @RequireVerifiedStudent()
  @AllowStudents()
  @ApiOperation({ summary: "Mint the caller's short-lived rotating member-card token" })
  token(@CurrentUser() user: AuthenticatedUser) {
    return this.service.mintForUser(user);
  }

  @Post("scan")
  @AllowWhileCharterBlocked()
  // AC_ACCOUNT is allowed in only to reach the event branch for its OWN events;
  // per-context authorization (BDE membership vs event scope) is enforced in the
  // service.
  //
  // STUDENTS is listed for one reason: a BDE member working the door has their
  // phone signed in with their `@insa-hdf.fr` account, which sits in the
  // `students` group and holds no grants. Nothing here can tell that login apart
  // from any other student, so this decorator only gets them as far as the
  // service, which resolves scanner authority from the PERSON behind the login
  // and refuses everybody else.
  @AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.AC_ACCOUNT, AuthGroup.STUDENTS)
  // For a person acting for an org this is only ever their own event's door.
  @AcModule("events")
  @AllowStudents()
  @ApiOperation({ summary: "Resolve a scanned member-card token (staff / event door)" })
  scan(@CurrentUser() user: AuthenticatedUser, @Body() dto: ScanRequestDto) {
    return this.service.scan(dto, user);
  }
}
