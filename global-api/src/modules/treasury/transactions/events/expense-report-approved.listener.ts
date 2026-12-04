import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import {
  TREASURY_EXPENSE_REPORT_APPROVED,
  type ExpenseReportApprovedPayload,
} from "@common/events/treasury.events";
import { TransactionsService } from "../services/transactions.service";

/**
 * Auto-creates an EXPENSE transaction whenever an NDF is approved.
 *
 * ExpenseReportsService emits `TREASURY_EXPENSE_REPORT_APPROVED` on approval and
 * this listener creates the matching EXPENSE transaction. Idempotent via the
 * unique partial index on `transactions(source_type, source_id)` (migration 0028),
 * so a re-emitted event refetches the existing transaction instead of duplicating.
 */
@Injectable()
export class ExpenseReportApprovedListener {
  private readonly logger = new Logger(ExpenseReportApprovedListener.name);

  constructor(private readonly transactions: TransactionsService) {}

  @OnEvent(TREASURY_EXPENSE_REPORT_APPROVED)
  async handle(payload: ExpenseReportApprovedPayload): Promise<void> {
    this.logger.log(`NDF ${payload.ndfNumber} approved — creating EXPENSE transaction`);
    await this.transactions.createFromExpenseReport({
      ndfId: payload.ndfId,
      ndfNumber: payload.ndfNumber,
      amount: payload.amount,
      submittedForOrgId: payload.submittedForOrgId,
      spendingEntityId: payload.spendingEntityId,
      ownerOrgId: payload.ownerOrgId,
      claimantFullName: payload.claimantFullName,
      approvedAt: payload.approvedAt,
      createdBy: payload.approvedBy,
    });
  }
}
