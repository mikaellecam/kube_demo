import type { Organization } from "@modules/organizations/entities/organization.schema";
import type { CategoryRef } from "@modules/organizations/dto/ac-directory.dto";
import type { OrgServiceAccount } from "@common/auth/service-accounts.service";
import type { AcFicheSectionDto } from "@modules/assos-clubs/overview/dto/ac-overview.dto";

/** Financial situation of one org for the current BDE mandate. */
export interface AcOrgFinancesDto {
  /** BDE mandate (Feb to Feb) the totals cover. */
  mandateYear: string;
  from: string;
  to: string;
  income: string;
  expense: string;
  net: string;
  transactionCount: number;
  /** Total allocated across every spending entity the org owns, for the mandate. */
  subvention: string;
}

/**
 * BDE-side detail of one association or club: who it is, whether it is set up,
 * and what its money looks like.
 *
 * The roster is deliberately NOT here. It comes from `/api/rosters?orgId=` so
 * that adding or removing a member invalidates the roster cache the dashboard
 * already keys on, instead of silently staling a copy embedded in this payload.
 */
export interface AcOrgDetailDto {
  org: Organization;
  categories: CategoryRef[];
  serviceAccounts: {
    /** Anything other than 1 needs fixing in Authentik. */
    count: number;
    accounts: OrgServiceAccount[];
  };
  fiche: {
    card: AcFicheSectionDto;
    detail: AcFicheSectionDto;
    lastSubmittedAt: string | null;
  };
  map: { hasPin: boolean; buildingCode: string | null };
  finances: AcOrgFinancesDto;
}
