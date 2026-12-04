import { Controller, Delete } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { type AuthenticatedUser } from "@common/auth/types";
import { AccountDeletionService } from "./services/account-deletion.service";

/**
 * `DELETE /api/me` — self-service account deletion (anonymise & purge). Any
 * authenticated user (students included) may delete their own account. See
 * {@link AccountDeletionService} for what is erased vs. retained, and the Authentik
 * caveat. Different HTTP verb from `MeController`'s GET/POST/PATCH on `/me`.
 */
@ApiTags("auth")
@ApiBearerAuth()
@Controller("me")
export class AccountController {
  constructor(private readonly service: AccountDeletionService) {}

  @Delete()
  @AllowStudents()
  @ApiOperation({ summary: "Delete (anonymise & purge) the caller's own account" })
  async deleteMe(@CurrentUser() user: AuthenticatedUser) {
    await this.service.deleteAccount(user.sub);
    // Return a body (not 204) so the mobile `apiFetch` — which always `res.json()`s
    // — can confirm success before tearing down the local session.
    return { ok: true };
  }
}
