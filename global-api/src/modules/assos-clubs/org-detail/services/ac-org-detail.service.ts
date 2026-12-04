import { Injectable } from "@nestjs/common";
import { MandateService } from "@common/mandate/mandate.service";
import { ServiceAccountsService } from "@common/auth/service-accounts.service";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { OrgCategoriesService } from "@modules/organizations/services/org-categories.service";
import { AppSubmissionsService } from "@modules/application/content/services/app-submissions.service";
import { PlacesService } from "@modules/carte/services/places.service";
import { BudgetsService } from "@modules/treasury/budgets/services/budgets.service";
import { AccountStatementService } from "@modules/treasury/reports/services/account-statement.service";
import { bdeScope } from "@modules/treasury/scope";
import type { AcOrgDetailDto } from "../dto/ac-org-detail.dto";

/**
 * BDE-side recap of one organization. Read-only composition, owns no tables.
 *
 * Money is computed through the same batched helpers the cross-org overview
 * uses (`allocatedByOrgForMandate`, `totalsByOrg`) rather than a second
 * per-org code path, so a club's row in the overview and its detail page can
 * never disagree. That also means the subvention here covers every spending
 * entity the org owns, matching what the club itself sees on /ma-tresorerie.
 */
@Injectable()
export class AcOrgDetailService {
  constructor(
    private readonly orgs: OrganizationsService,
    private readonly orgCategories: OrgCategoriesService,
    private readonly serviceAccounts: ServiceAccountsService,
    private readonly submissions: AppSubmissionsService,
    private readonly places: PlacesService,
    private readonly budgets: BudgetsService,
    private readonly statement: AccountStatementService,
    private readonly mandate: MandateService,
  ) {}

  async getDetail(orgId: string): Promise<AcOrgDetailDto> {
    // Throws 404 before anything else runs if the org does not exist.
    const org = await this.orgs.findById(orgId);

    const mandateYear = this.mandate.currentBdeMandate();
    const window = this.mandate.mandateWindow(mandateYear);
    const ids = [orgId];

    const [categories, accounts, fiches, pins, allocated, totals] = await Promise.all([
      this.orgCategories.getForOrg(orgId),
      this.serviceAccounts.listByOrg(ids),
      this.submissions.ficheSummaryForOrgs(ids),
      this.places.listAcOrgs(),
      this.budgets.allocatedByOrgForMandate(ids, mandateYear),
      this.statement.totalsByOrg(ids, window, bdeScope(await this.orgs.umbrellaOrgId())),
    ]);

    const bound = accounts.get(orgId) ?? [];
    const fiche = fiches.get(orgId) ?? {
      card: { live: false, open: null },
      detail: { live: false, open: null },
      lastSubmittedAt: null,
    };
    const pin = pins.find((p) => p.orgId === orgId)?.pin ?? null;
    const ledger = totals.get(orgId);

    return {
      org,
      categories,
      serviceAccounts: { count: bound.length, accounts: bound },
      fiche,
      map: { hasPin: pin !== null, buildingCode: pin?.buildingCode ?? null },
      finances: {
        mandateYear,
        from: window.from,
        to: window.to,
        income: ledger?.income ?? "0.00",
        expense: ledger?.expense ?? "0.00",
        net: ledger?.net ?? "0.00",
        transactionCount: ledger?.count ?? 0,
        subvention: allocated.get(orgId) ?? "0.00",
      },
    };
  }
}
