import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { TransactionsModule } from "../transactions/transactions.module";
import { BilanService } from "./services/bilan.service";
import { MandateReportService } from "./services/mandate-report.service";
import { AccountStatementService } from "./services/account-statement.service";
import { AccountStatementExportService } from "./services/account-statement-export.service";
import { LedgerControlService } from "./services/ledger-control.service";
import { BilanMailService } from "./services/bilan-mail.service";
import { ReportsController } from "./controllers/reports.controller";

/**
 * Reports feature module (Treasury domain).
 *
 * Exports `AccountStatementService` so the org-profile recap (and the V3.1
 * club-treasury endpoints) can reuse the per-org totals computation.
 */
@Module({
  imports: [OrganizationsModule, TransactionsModule],
  providers: [
    BilanService,
    MandateReportService,
    AccountStatementService,
    AccountStatementExportService,
    LedgerControlService,
    BilanMailService,
  ],
  controllers: [ReportsController],
  exports: [
    AccountStatementService,
    AccountStatementExportService,
    LedgerControlService,
    BilanService,
  ],
})
export class ReportsModule {}
