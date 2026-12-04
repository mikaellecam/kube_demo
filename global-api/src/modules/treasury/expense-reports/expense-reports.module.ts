import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { ReimbursementProfilesModule } from "@modules/reimbursement-profiles/reimbursement-profiles.module";
import { TransactionsModule } from "../transactions/transactions.module";
import { SettingsModule } from "@modules/settings/settings.module";
import { ExpenseReportsService } from "./services/expense-reports.service";
import { ExpenseReportsController } from "./controllers/expense-reports.controller";
import { MyOrgExpenseReportsController } from "./controllers/my-org-expense-reports.controller";

@Module({
  imports: [
    OrganizationsModule,
    ReimbursementProfilesModule,
    TransactionsModule,
    // AppSettingsService owns the `app_settings` singleton, which carries the
    // NDF submission kill-switch read on every create().
    SettingsModule,
  ],
  providers: [ExpenseReportsService],
  controllers: [ExpenseReportsController, MyOrgExpenseReportsController],
  exports: [ExpenseReportsService],
})
export class ExpenseReportsModule {}
