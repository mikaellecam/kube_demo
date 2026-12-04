import { Body, Controller, Get, Put } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { type AuthenticatedUser } from "@common/auth/types";
import { ReimbursementProfilesService } from "../services/reimbursement-profiles.service";
import { UpsertReimbursementProfileDto } from "../dto/reimbursement-profile.dto";

/**
 * The current user's own saved reimbursement details. Access mirrors NDF
 * submission (any authenticated dashboard user); a user only ever reads/writes
 * their own profile, so no group/grant gate is needed.
 */
@ApiTags("me")
@ApiBearerAuth()
@Controller("me/reimbursement-profile")
export class ReimbursementProfilesController {
  constructor(private readonly profiles: ReimbursementProfilesService) {}

  @Get()
  @ApiOperation({ summary: "The current user's saved reimbursement details (IBAN decrypted)" })
  get(@CurrentUser() user: AuthenticatedUser) {
    return this.profiles.getForOwner(user.sub);
  }

  @Put()
  @ApiOperation({ summary: "Create or update the current user's saved reimbursement details" })
  async upsert(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpsertReimbursementProfileDto) {
    await this.profiles.upsert(user.sub, dto);
    return this.profiles.getForOwner(user.sub);
  }
}
