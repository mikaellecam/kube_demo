import { Module } from "@nestjs/common";
import { MandateModule } from "@common/mandate/mandate.module";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { BudgetsModule } from "../budgets/budgets.module";
import { ReportsModule } from "../reports/reports.module";
import { MyOrgTreasuryService } from "./services/my-org-treasury.service";
import { MyOrgTreasuryController } from "./controllers/my-org-treasury.controller";
import { MyOrgLedgerController } from "./controllers/my-org-ledger.controller";
import { TransactionsModule } from "../transactions/transactions.module";
import { BankEntriesModule } from "../bank-entries/bank-entries.module";
import { CashModule } from "../cash/cash.module";

/**
 * A&C treasury space (Treasury domain). Owns no tables — it composes
 * `AccountStatementService` and `BudgetsService` behind a session-scoped
 * façade so an org can read its own money without the `treasury` grant.
 */
@Module({
  imports: [
    MandateModule,
    OrganizationsModule,
    BudgetsModule,
    ReportsModule,
    // The A&C write half delegates to the same services the BDE side uses; it
    // adds a session-derived scope, not a second implementation.
    // (`AcAccessService`, for the treasury toggle, comes from a @Global module.)
    TransactionsModule,
    BankEntriesModule,
    CashModule,
  ],
  providers: [MyOrgTreasuryService],
  controllers: [MyOrgTreasuryController, MyOrgLedgerController],
  exports: [MyOrgTreasuryService],
})
export class MyOrgTreasuryModule {}
