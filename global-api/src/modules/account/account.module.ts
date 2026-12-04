import { Module } from "@nestjs/common";
import { AccountDeletionService } from "./services/account-deletion.service";
import { AccountController } from "./account.controller";
import { AccountDeletionsAdminController } from "./account-deletions-admin.controller";

/**
 * Account lifecycle — currently self-service deletion (`DELETE /api/me`). Owns the
 * `account_deletions` tracking table; the deletion service is the one deliberate
 * cross-domain write path (GDPR erasure is inherently cross-cutting).
 */
@Module({
  providers: [AccountDeletionService],
  controllers: [AccountController, AccountDeletionsAdminController],
  exports: [AccountDeletionService],
})
export class AccountModule {}
