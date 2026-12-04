import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { TransactionsModule } from "@modules/treasury/transactions/transactions.module";
import { BankEntriesService } from "./services/bank-entries.service";
import { BankAccountConfigService } from "./services/bank-account-config.service";
import { ReconciliationsService } from "./services/reconciliations.service";
import { BankStatementImportService } from "./services/bank-statement-import.service";
import { BankEntriesController } from "./controllers/bank-entries.controller";

/**
 * BankEntries feature module (Treasury domain).
 */
@Module({
  // `TransactionsModule` one way only, for the import preview's informational
  // "is this movement already in Compta détaillée?" check. Nothing in that
  // module's own import chain reaches back here, so the graph stays acyclic.
  imports: [OrganizationsModule, TransactionsModule],
  providers: [
    BankEntriesService,
    BankAccountConfigService,
    ReconciliationsService,
    BankStatementImportService,
  ],
  controllers: [BankEntriesController],
  // `BankAccountConfigService` is exported for the A&C ledger space: an
  // association sets its own opening balance, on its own row.
  exports: [BankEntriesService, BankAccountConfigService, ReconciliationsService],
})
export class BankEntriesModule {}
