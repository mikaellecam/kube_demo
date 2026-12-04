import { Module } from "@nestjs/common";
import { TransactionsModule } from "./transactions/transactions.module";
import { BankEntriesModule } from "./bank-entries/bank-entries.module";
import { CashModule } from "./cash/cash.module";
import { ExpenseReportsModule } from "./expense-reports/expense-reports.module";
import { BudgetsModule } from "./budgets/budgets.module";
import { ReportsModule } from "./reports/reports.module";
import { MyOrgTreasuryModule } from "./my-org/my-org-treasury.module";
import { TreasuryRequestsModule } from "./requests/treasury-requests.module";
import { TreasuryNotesModule } from "./notes/treasury-notes.module";

/**
 * Treasury domain barrel module.
 *
 * Imports all treasury sub-modules.
 * Exports only the services that other domains may need:
 * - TransactionsService → events domain (V2) will create revenue transactions
 * - BudgetsService → events domain (V2) may check budget availability
 * - ExpenseReportsService → may be consumed by spaces domain (V2)
 *
 * Internal modules (cash, reports) are NOT exported.
 */
@Module({
  imports: [
    TransactionsModule,
    BankEntriesModule,
    CashModule,
    ExpenseReportsModule,
    BudgetsModule,
    ReportsModule,
    MyOrgTreasuryModule,
    TreasuryRequestsModule,
    TreasuryNotesModule,
  ],
  exports: [
    TransactionsModule,
    BudgetsModule,
    ExpenseReportsModule,
    ReportsModule,
    TreasuryRequestsModule,
  ],
})
export class TreasuryModule {}
