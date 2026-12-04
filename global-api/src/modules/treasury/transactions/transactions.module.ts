import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { TransactionsService } from "./services/transactions.service";
import { TransactionsExportService } from "./services/transactions-export.service";
import { TransactionsController } from "./controllers/transactions.controller";
import { ExpenseReportApprovedListener } from "./events/expense-report-approved.listener";
import { TreasuryRequestApprovedListener } from "./events/treasury-request-approved.listener";
import { CotisationPaidListener } from "./events/cotisation-paid.listener";
import { CotisationBatchesService } from "./services/cotisation-batches.service";
import { SettingsModule } from "@modules/settings/settings.module";
import { TreasuryRequestsModule } from "../requests/treasury-requests.module";
import { PermanencesModule } from "@modules/permanences/permanences.module";
import { PermanenceImportService } from "./services/permanence-import.service";
import { TransactionCashLegService } from "./services/transaction-cash-leg.service";

/**
 * Transactions feature module (Treasury domain).
 *
 * Exports `TransactionsService` so the NDF approval listener (Sprint 5) and
 * the reports module (Sprint 4) can call into it.
 *
 * Listeners are registered as providers so NestJS picks up their `@OnEvent`
 * decorators at module init.
 */
@Module({
  // `PermanencesModule` is imported one way only: the stand module must never
  // import the treasury back, or the graph cycles.
  imports: [OrganizationsModule, TreasuryRequestsModule, SettingsModule, PermanencesModule],
  providers: [
    TransactionsService,
    TransactionCashLegService,
    TransactionsExportService,
    CotisationBatchesService,
    PermanenceImportService,
    ExpenseReportApprovedListener,
    TreasuryRequestApprovedListener,
    CotisationPaidListener,
  ],
  controllers: [TransactionsController],
  // `CotisationBatchesService` is exported because CotisantsService stamps the
  // configured price from it at creation time.
  exports: [TransactionsService, CotisationBatchesService],
})
export class TransactionsModule {}
