import { Global, Module } from "@nestjs/common";
import { TransactionsModule } from "@modules/treasury/transactions/transactions.module";
import { CotisantsService } from "./services/cotisants.service";
import { CotisantsController } from "./controllers/cotisants.controller";
import { CotisationRenewalService } from "./services/cotisation-renewal.service";
import { CotisationRenewalPublicController } from "./controllers/cotisation-renewal-public.controller";
import { CotisationRenewalAdminController } from "./controllers/cotisation-renewal-admin.controller";
import { CotisationImportService } from "./services/cotisation-import.service";
import { CotisationImportController } from "./controllers/cotisation-import.controller";
import { CotisationClaimService } from "./services/cotisation-claim.service";
import { CotisationClaimController } from "./controllers/cotisation-claim.controller";

@Global()
@Module({
  // For `CotisationBatchesService`, which supplies the configured cotisation
  // price stamped onto each payment. No cycle: TransactionsModule reaches
  // CotisantsService through this module being @Global, not by importing it.
  imports: [TransactionsModule],
  providers: [
    CotisantsService,
    CotisationRenewalService,
    CotisationImportService,
    CotisationClaimService,
  ],
  controllers: [
    CotisantsController,
    CotisationRenewalPublicController,
    CotisationRenewalAdminController,
    CotisationImportController,
    CotisationClaimController,
  ],
  exports: [
    CotisantsService,
    CotisationRenewalService,
    CotisationImportService,
    CotisationClaimService,
  ],
})
export class CotisantsModule {}
