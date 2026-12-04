import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { BudgetsService } from "./services/budgets.service";
import { OrgBudgetLinesService } from "./services/org-budget-lines.service";
import { BudgetsController } from "./controllers/budgets.controller";

/**
 * Budgets feature module (Treasury domain).
 *
 * Exports `BudgetsService` so the mandate report (Sprint 4) and any V2 event
 * module that may check budget availability can read allocations.
 */
@Module({
  imports: [OrganizationsModule],
  providers: [BudgetsService, OrgBudgetLinesService],
  controllers: [BudgetsController],
  // `OrgBudgetLinesService` is exported for the A&C space, which owns the
  // write surface; this module still owns the table.
  exports: [BudgetsService, OrgBudgetLinesService],
})
export class BudgetsModule {}
