import { Injectable } from "@nestjs/common";
import { MandateService } from "@common/mandate/mandate.service";
import { AcMandatesService } from "@modules/organizations/services/ac-mandates.service";
import { ServiceAccountsService } from "@common/auth/service-accounts.service";
import { AcAccessService } from "@modules/ac-access/services/ac-access.service";
import {
  OrganizationsService,
  type AcOverviewBaseItem,
} from "@modules/organizations/services/organizations.service";
import { OrgCategoriesService } from "@modules/organizations/services/org-categories.service";
import {
  AppSubmissionsService,
  type FicheSummary,
} from "@modules/application/content/services/app-submissions.service";
import { OrgMembershipsService } from "@modules/memberships/services/org-memberships.service";
import { PlacesService } from "@modules/carte/services/places.service";
import { BudgetsService } from "@modules/treasury/budgets/services/budgets.service";
import { AccountStatementService } from "@modules/treasury/reports/services/account-statement.service";
import { bdeScope } from "@modules/treasury/scope";
import { TreasuryRequestsService } from "@modules/treasury/requests/services/treasury-requests.service";
import { ExpenseReportsService } from "@modules/treasury/expense-reports/services/expense-reports.service";
import { EventsService } from "@modules/events/services/events.service";
import { FeedService } from "@modules/application/feed/services/feed.service";
import { SubscriptionsService } from "@modules/subscriptions/services/subscriptions.service";
import type {
  AcOverviewDto,
  AcOverviewRowDto,
  AcOverviewTotalsDto,
  AcMoneyDto,
  AcHealthDto,
} from "../dto/ac-overview.dto";

/** The five setup steps the health score counts. */
export const HEALTH_STEPS = 5;

const BLANK_FICHE: FicheSummary = {
  card: { live: false, open: null },
  detail: { live: false, open: null },
  lastSubmittedAt: null,
};

/**
 * The cross-org read model behind /assos-clubs: every club on one screen, with
 * the four things the pôle actually needs — is it set up, is it alive, what is
 * it doing with the money, and what does the BDE owe it an answer on.
 *
 * PERFORMANCE IS THE DESIGN CONSTRAINT. Every input is fetched with ONE batched
 * call for all orgs at once, so the query count is constant (about a dozen)
 * rather than proportional to the number of clubs. The trap this avoids is
 * `AccountStatementService.compute()`, which returns every transaction row for
 * an org and walks them in JS: calling it per org would be a full table scan per
 * club. Never add a per-org call to this service. If a new field only has a
 * `(orgId)` accessor, add the batched form to the owning service first.
 *
 * Owns no tables: it composes the owning domains' services.
 */
@Injectable()
export class AcOverviewService {
  constructor(
    private readonly orgs: OrganizationsService,
    private readonly serviceAccounts: ServiceAccountsService,
    private readonly access: AcAccessService,
    private readonly orgCategories: OrgCategoriesService,
    private readonly submissions: AppSubmissionsService,
    private readonly memberships: OrgMembershipsService,
    private readonly places: PlacesService,
    private readonly budgets: BudgetsService,
    private readonly statement: AccountStatementService,
    private readonly requests: TreasuryRequestsService,
    private readonly expenseReports: ExpenseReportsService,
    private readonly events: EventsService,
    private readonly feed: FeedService,
    private readonly subscriptions: SubscriptionsService,
    private readonly mandate: MandateService,
    private readonly mandates: AcMandatesService,
  ) {}

  async getOverview(): Promise<AcOverviewDto> {
    const base = await this.orgs.listAcOverviewBase();
    const orgIds = base.map((o) => o.id);

    // The BDE year for the money it allocates, each org's OWN year for its
    // members: the two calendars only agree outside the May-to-August window.
    const bdeMandateYear = this.mandate.currentBdeMandate();
    const window = this.mandate.mandateWindow(bdeMandateYear);
    const yearByOrg = await this.mandates.defaultYearByOrg(orgIds);

    const [
      serviceAccounts,
      accessCounts,
      logos,
      categories,
      fiches,
      memberCounts,
      pins,
      allocated,
      totals,
      requestSummary,
      ndf,
      eventCounts,
      feedSummary,
      subscriberCounts,
    ] = await Promise.all([
      this.serviceAccounts.listByOrg(orgIds),
      this.access.countByOrg(orgIds),
      this.submissions.getLiveAcProfiles(orgIds),
      this.orgCategories.getCategoriesForOrgs(orgIds),
      this.submissions.ficheSummaryForOrgs(orgIds),
      this.memberships.countByOrgForYears(yearByOrg),
      this.places.listAcOrgs(),
      this.budgets.allocatedByOrgForMandate(orgIds, bdeMandateYear),
      this.statement.totalsByOrg(orgIds, window, bdeScope(await this.orgs.umbrellaOrgId())),
      this.requests.summaryByOrg(orgIds),
      this.expenseReports.countsByOrg(orgIds, window),
      this.events.countsByOwnerOrg(orgIds),
      this.feed.summaryByAuthorOrg(orgIds),
      this.subscriptions.countByOrg(orgIds),
    ]);

    const pinnedOrgIds = new Set(pins.filter((p) => p.pin !== null).map((p) => p.orgId));

    const rows = base.map((org): AcOverviewRowDto => {
      const fiche = fiches.get(org.id) ?? BLANK_FICHE;
      const orgCategories = categories.get(org.id) ?? [];
      const memberCount = memberCounts.get(org.id) ?? 0;
      const serviceAccountCount = (serviceAccounts.get(org.id) ?? []).length;
      const eventRow = eventCounts.get(org.id) ?? {
        total: 0,
        upcoming: 0,
        pending: 0,
        lastAt: null,
      };
      const feedRow = feedSummary.get(org.id) ?? { published: 0, pending: 0, lastAt: null };
      const ndfRow = ndf.get(org.id) ?? { pending: 0, approvedTotal: "0.00" };
      const requestRow = requestSummary.get(org.id) ?? { pending: 0 };

      const money = moneyFor(org, allocated.get(org.id) ?? "0.00", totals.get(org.id), ndfRow);

      const pendingFiches =
        (fiche.card.open === "PENDING" ? 1 : 0) + (fiche.detail.open === "PENDING" ? 1 : 0);
      const todoTotal =
        pendingFiches + eventRow.pending + feedRow.pending + requestRow.pending + ndfRow.pending;

      return {
        org,
        logoUrl: logos.get(org.id)?.logoUrl ?? null,
        health: withScore({
          serviceAccountCount,
          accessCount: accessCounts.get(org.id) ?? 0,
          fiche: { card: fiche.card, detail: fiche.detail },
          categories: orgCategories,
          hasPin: pinnedOrgIds.has(org.id),
          memberCount,
        }),
        activity: {
          events: { total: eventRow.total, upcoming: eventRow.upcoming, lastAt: eventRow.lastAt },
          posts: { published: feedRow.published, lastAt: feedRow.lastAt },
          subscribers: subscriberCounts.get(org.id) ?? 0,
          lastSignOfLife: latest(eventRow.lastAt, feedRow.lastAt),
        },
        money,
        todo: {
          fiches: pendingFiches,
          events: eventRow.pending,
          posts: feedRow.pending,
          treasuryRequests: requestRow.pending,
          expenseReports: ndfRow.pending,
          total: todoTotal,
        },
      };
    });

    // The calendar's year, for the header. Each row's member count is taken in
    // that org's OWN recorded term, which is what `yearByOrg` above resolves.
    return {
      mandateYear: this.mandate.currentAcMandate(),
      bdeMandateYear,
      window,
      rows,
      totals: totalsOf(rows),
    };
  }
}

/**
 * An ASSOCIATION banks its own money, so the BDE ledger cannot say what it
 * spent, only what the BDE granted it. Reporting 0 there would read as "spent
 * nothing" rather than "not our books", which is a different and much more
 * alarming statement.
 */
export function moneyFor(
  org: Pick<AcOverviewBaseItem, "type">,
  allocated: string,
  ledger: { expense: string } | undefined,
  ndf: { pending: number; approvedTotal: string },
): AcMoneyDto {
  if (org.type === "ASSOCIATION") {
    return { subvention: { allocated, spent: null, remaining: null }, expenseReports: ndf };
  }
  const spent = Number(ledger?.expense ?? 0);
  return {
    subvention: {
      allocated,
      spent: spent.toFixed(2),
      // Same formula as MyOrgTreasuryService, so the two views agree.
      remaining: (Number(allocated) - spent).toFixed(2),
    },
    expenseReports: ndf,
  };
}

/** The later of two ISO timestamps, either of which may be absent. */
export function latest(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

/**
 * How many of the five setup steps a club has done: a bound service account, a
 * live fiche card, at least one theme, a map pin, and a roster for the current
 * mandate.
 *
 * Note the account step is `=== 1`, not `> 0`: two logins bound to one org is a
 * passation leftover that someone has to clean up in Authentik, so it is not a
 * finished step either.
 */
export function healthScore(health: Omit<AcHealthDto, "score">): number {
  return [
    health.accessCount > 0,
    health.fiche.card.live,
    health.categories.length > 0,
    health.hasPin,
    health.memberCount > 0,
  ].filter(Boolean).length;
}

/** Stamp a health object with its own score. */
export function withScore(health: Omit<AcHealthDto, "score">): AcHealthDto {
  return { ...health, score: healthScore(health) };
}

/** KPI rollup across every club. */
export function totalsOf(rows: AcOverviewRowDto[]): AcOverviewTotalsDto {
  const sum = (pick: (r: AcOverviewRowDto) => string | null) =>
    rows.reduce((acc, r) => acc + Number(pick(r) ?? 0), 0);
  const health = rows.reduce((acc, r) => acc + r.health.score, 0);
  return {
    orgs: rows.length,
    clubs: rows.filter((r) => r.org.type === "CLUB").length,
    associations: rows.filter((r) => r.org.type === "ASSOCIATION").length,
    withoutServiceAccount: rows.filter((r) => r.health.serviceAccountCount === 0).length,
    withoutAccess: rows.filter((r) => r.health.accessCount === 0).length,
    withoutLiveFiche: rows.filter((r) => !r.health.fiche.card.live).length,
    withoutMembers: rows.filter((r) => r.health.memberCount === 0).length,
    subventionAllocated: sum((r) => r.money.subvention.allocated).toFixed(2),
    subventionRemaining: sum((r) => r.money.subvention.remaining).toFixed(2),
    todo: rows.reduce((acc, r) => acc + r.todo.total, 0),
    averageHealth: rows.length === 0 ? "0.0" : (health / rows.length).toFixed(1),
  };
}
