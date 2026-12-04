import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { ThrottleExpensive } from "@common/throttler/throttling";
import { CotisationClaimService } from "../services/cotisation-claim.service";
import { ClaimCotisationDto } from "../dto/cotisation-import.dto";

/**
 * A student attaching their paper cotisation to their own account.
 *
 * Mounted outside `MeController` so this one route keeps its own explicit group
 * list. `AC_ACCOUNT` is excluded deliberately: `GroupsGuard` fails open for a
 * controller that declares nothing, and a shared club credential has no business
 * on a path that merges person records.
 *
 * It deliberately does NOT carry `@RequireVerifiedStudent()`. That guard passes
 * on a proven school address or an unexpired grace window, and school addresses
 * no longer work, so decorating this would eventually close it to exactly the
 * students it exists for. It is listed as a considered exemption in
 * `verified-student-coverage.spec.ts`.
 */
@ApiTags("cotisation-claim")
@ApiBearerAuth()
@Controller("me/cotisation")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF, AuthGroup.STUDENTS)
export class CotisationClaimController {
  constructor(private readonly service: CotisationClaimService) {}

  @Post("claim")
  // Load-bearing, not decoration: SessionGuard rejects the STUDENTS group with
  // 403 STUDENTS_NOT_ALLOWED unless a route opts in, so without this the one
  // path built for students would be unreachable by every student.
  @AllowStudents()
  @ThrottleExpensive()
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Attach a paper cotisation to this account by proving the phone number given at the desk",
  })
  claim(@Body() dto: ClaimCotisationDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.claim(user.sub, dto.phone);
  }
}
