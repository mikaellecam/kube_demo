import { Controller, Get, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { BdiOnly } from "@common/auth/decorators/bdi-only.decorator";
import { AuthGroup } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { AccountDeletionService } from "./services/account-deletion.service";
import { AccountDeletionsQueryDto } from "./dto/account-deletions.dto";

/**
 * BDI-only queue of account deletions awaiting the MANUAL Authentik-side deletion
 * (the backend has no Authentik admin API). An admin reads the `authentikSubject`,
 * deletes the identity in Authentik, then marks the record handled.
 */
@ApiTags("account")
@ApiBearerAuth()
@Controller("account-deletions")
@AllowGroups(AuthGroup.BDI)
@BdiOnly()
export class AccountDeletionsAdminController {
  constructor(private readonly service: AccountDeletionService) {}

  @Get()
  @ApiOperation({ summary: "List account-deletion records (default: pending Authentik deletion)" })
  list(@Query() query: AccountDeletionsQueryDto) {
    return this.service.listDeletions(query.status ?? "PENDING");
  }

  @Post(":id/authentik-deleted")
  @Audit({ entityType: "account_deletion", action: "UPDATE", idFrom: "param" })
  @ApiOperation({ summary: "Mark the Authentik identity as deleted (handled)" })
  markDone(@Param("id", ParseUUIDPipe) id: string) {
    return this.service.markAuthentikDeleted(id);
  }
}
