import { Injectable } from "@nestjs/common";
import { MandateService } from "@common/mandate/mandate.service";
import { MandateReportResponse, MandateReportRow } from "../dto/reports.dto";
import type { TreasuryScope } from "@modules/treasury/scope";
import { BilanService } from "./bilan.service";

@Injectable()
export class MandateReportService {
  constructor(
    private readonly bilan: BilanService,
    private readonly mandate: MandateService,
  ) {}

  /**
   * Recettes and dépenses per spending entity over the BDE mandate window
   * (02-15 to 02-14; throws on a malformed year).
   *
   * This is the bilan over that window, flattened: same books, same exclusions
   * (DEPOT_ESPECES is not a result), so the two reports
   * cannot disagree about a mandate. It used to set spend against
   * `budget_allocations`, but a subvention is a recette line in the compta
   * détaillée like any other, and it now counts as one (GENERAL-89).
   */
  async compute(books: TreasuryScope, mandateYearInput?: string): Promise<MandateReportResponse> {
    const mandateYear = mandateYearInput ?? this.mandate.currentBdeMandate();
    const bilan = await this.bilan.compute(this.mandate.mandateWindow(mandateYear), books);

    const rows: MandateReportRow[] = bilan.groups
      .flatMap((g) => g.entities)
      .map((e) => ({
        spendingEntityId: e.spendingEntityId,
        entityName: e.entityName,
        parentOrgName: e.parentOrgName,
        bdePoleName: e.bdePoleName,
        income: e.income,
        expense: e.expense,
        difference: e.net,
      }))
      .sort((a, b) => {
        const pa = (poleOrParent(a) ?? "").localeCompare(poleOrParent(b) ?? "");
        return pa !== 0 ? pa : a.entityName.localeCompare(b.entityName);
      });

    const { income, expense, net } = bilan.totals;
    return { mandateYear, rows, totals: { income, expense, difference: net } };
  }
}

/**
 * The "Pôle / parent" a line sorts and prints under: its BDE pôle when it has
 * one, otherwise the org it rolls up to. Without the pôle every BDE line read
 * "BDE", which is the parent and says nothing about who spent it.
 */
export function poleOrParent(r: Pick<MandateReportRow, "bdePoleName" | "parentOrgName">) {
  return r.bdePoleName ? `Pôle ${r.bdePoleName}` : r.parentOrgName;
}
