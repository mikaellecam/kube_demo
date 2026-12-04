import { Module } from "@nestjs/common";
import { TreasuryRequestsService } from "./services/treasury-requests.service";
import { MyOrgTreasuryRequestsController } from "./controllers/my-org-treasury-requests.controller";
import { TreasuryRequestsAdminController } from "./controllers/treasury-requests-admin.controller";

/**
 * A&C treasury requests (Treasury domain) — the write half of the A&C space.
 *
 * Imports nothing from `transactions`: approval only emits an event, and the
 * ledger row is created by a listener on the other side. That keeps the
 * dependency one-way (TransactionsModule → this) and avoids a cycle.
 */
@Module({
  providers: [TreasuryRequestsService],
  controllers: [MyOrgTreasuryRequestsController, TreasuryRequestsAdminController],
  exports: [TreasuryRequestsService],
})
export class TreasuryRequestsModule {}
