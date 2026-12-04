import { Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { computeCharterStatus, type CharterStatus } from "@common/auth/charter-access";
import { loadCharterFacts, loadCharterFactsForOrgs } from "@common/auth/charter-facts";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { acMandates } from "@modules/organizations/entities/ac-mandate.schema";
import { acCharters } from "../entities/ac-charter.schema";
import { AcCharterTemplatesService } from "./ac-charter-templates.service";
import {
  CHARTER_ORG_TYPES,
  type AcCharterBoardRowDto,
  type AcCharterStatusDto,
  type CharterOrgType,
} from "../dto/ac-charter.dto";

/**
 * Charter compliance, as told to an organization about itself and to the BDE
 * about everyone.
 *
 * Clubs and associations are both covered, under the same rule, each against its
 * own template. The type is resolved here once and the matching template handed
 * to the DTO, so a club is never shown the associations' document to download.
 *
 * Both go through `loadCharterFacts` + `computeCharterStatus`, the same pair the
 * write-block guard uses. That is deliberate and worth the cost: the board could
 * be one clever query instead of one per org, but then the page telling the BDE
 * an association is fine and the guard refusing that association's writes would
 * be two independent implementations of the same rule, free to disagree. At A&C
 * scale (tens of organizations, indexed single-row reads) the honest version is
 * not measurably slower.
 */
/** What the board and the org's own page each need to know about its charters. */
interface CharterSummary {
  activeId: string | null;
  pendingId: string | null;
  lastRejectionReason: string | null;
  lastSubmittedAt: Date | null;
}

/** The UMBRELLA row signs nothing, and neither does an org we could not read. */
function charterOrgType(type: string | null | undefined): CharterOrgType | null {
  return type === "CLUB" || type === "ASSOCIATION" ? type : null;
}

const EMPTY_CHARTERS: CharterSummary = {
  activeId: null,
  pendingId: null,
  lastRejectionReason: null,
  lastSubmittedAt: null,
};

/**
 * Reduce one org's charter rows, newest first.
 *
 * Shared by the single-org and the batched readers on purpose: the reduction is
 * the part with the judgement in it (which row counts as the last rejection,
 * which as the last submission), and two copies of that is how a board row and
 * an org's own page start disagreeing about the same charter.
 */
function summarise(
  rows: { id: string; status: string; rejectionReason: string | null; uploadedAt: Date }[],
): CharterSummary {
  const rejected = rows.find((r) => r.status === "REJECTED");
  return {
    activeId: rows.find((r) => r.status === "ACTIVE")?.id ?? null,
    pendingId: rows.find((r) => r.status === "PENDING")?.id ?? null,
    lastRejectionReason: rejected?.rejectionReason ?? null,
    lastSubmittedAt: rows[0]?.uploadedAt ?? null,
  };
}

@Injectable()
export class AcCharterStatusService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly templates: AcCharterTemplatesService,
  ) {}

  async forOrg(orgId: string): Promise<AcCharterStatusDto> {
    const facts = await loadCharterFacts(this.db, orgId);
    const status = computeCharterStatus(facts);
    // Taken from the facts row rather than re-read: it is the same value the
    // template join above already used, so the document offered for download
    // cannot be of a different type than the one the status was computed from.
    const orgType = charterOrgType(facts?.orgType);
    const [template, charters] = await Promise.all([
      orgType ? this.templates.current(orgType) : Promise.resolve(null),
      this.chartersFor(orgId),
    ]);
    return this.toDto(status, orgType, template, charters);
  }

  /**
   * Every club and association with its derived state, for the BDE compliance
   * board.
   *
   * FOUR queries, whatever the number of organizations. It used to be one per
   * org for the facts plus three more each for the charters, the mandate and the
   * extension, so twenty associations meant eighty-one round trips inside one
   * request, on a page whose whole job is to list them.
   *
   * Both types are listed even before their template exists. A club with no
   * published club charter comes back NOT_APPLICABLE, which is the answer the
   * BDE needs while it prepares that campaign, and it is what makes the board
   * usable as the checklist for launching one.
   *
   * What is batched is the LOADING. Every row is still decided by
   * `computeCharterStatus`, the same pure function the write-block guard calls,
   * so this page cannot tell the BDE an association is fine while the guard is
   * refusing its writes. That property was the reason for the slow version, and
   * it survives intact.
   */
  async board(): Promise<AcCharterBoardRowDto[]> {
    const orgs = await this.db
      .select({
        id: organizations.id,
        name: organizations.name,
        type: organizations.type,
        contactEmail: organizations.contactEmail,
      })
      .from(organizations)
      .where(
        and(
          inArray(organizations.type, [...CHARTER_ORG_TYPES]),
          eq(organizations.status, "ACTIVE"),
          isNull(organizations.deletedAt),
        ),
      )
      .orderBy(organizations.name);
    if (orgs.length === 0) return [];

    const orgIds = orgs.map((o) => o.id);
    const [templates, facts, chartersByOrg, mandatesByOrg] = await Promise.all([
      // Two rows at most, so the mixed list resolves its template per row
      // without a query per organization.
      this.templates.currentRowsByType(),
      loadCharterFactsForOrgs(this.db, orgIds),
      this.chartersForOrgs(orgIds),
      this.latestMandateByOrg(orgIds),
    ]);

    const rows = orgs.map((org) => {
      const status = computeCharterStatus(facts.get(org.id) ?? null);
      const charters = chartersByOrg.get(org.id) ?? EMPTY_CHARTERS;
      const mandate = mandatesByOrg.get(org.id) ?? null;
      const orgType = charterOrgType(org.type);
      return {
        ...this.toDto(status, orgType, orgType ? (templates.get(orgType) ?? null) : null, charters),
        orgId: org.id,
        orgName: org.name,
        contactEmail: org.contactEmail,
        presidentName: mandate?.president ?? null,
        mandateYear: mandate?.year ?? null,
        lastSubmittedAt: charters.lastSubmittedAt,
        // Already resolved by the facts query, so no separate read for it.
        extensionUntil: facts.get(org.id)?.extensionUntil ?? null,
      } satisfies AcCharterBoardRowDto;
    });

    // Soonest deadline first: this page exists to answer "who do I chase next".
    return rows.sort((a, b) => (a.blocksOn ?? "9999").localeCompare(b.blocksOn ?? "9999"));
  }

  /** The raw predicate, for callers that only need the boolean. */
  async isWriteBlocked(orgId: string): Promise<boolean> {
    const facts = await loadCharterFacts(this.db, orgId);
    return computeCharterStatus(facts).writeBlocked;
  }

  /** The charter rows of many orgs at once, grouped and reduced the same way. */
  private async chartersForOrgs(orgIds: string[]): Promise<Map<string, CharterSummary>> {
    const rows = await this.db
      .select({
        orgId: acCharters.orgId,
        id: acCharters.id,
        status: acCharters.status,
        rejectionReason: acCharters.rejectionReason,
        uploadedAt: acCharters.uploadedAt,
      })
      .from(acCharters)
      .where(and(inArray(acCharters.orgId, orgIds), isNull(acCharters.deletedAt)))
      .orderBy(desc(acCharters.uploadedAt));

    const grouped = new Map<string, typeof rows>();
    for (const row of rows) {
      const list = grouped.get(row.orgId);
      if (list) list.push(row);
      else grouped.set(row.orgId, [row]);
    }
    const out = new Map<string, CharterSummary>();
    for (const [orgId, list] of grouped) out.set(orgId, summarise(list));
    return out;
  }

  /** The most recent term per org, for the president and year columns. */
  private async latestMandateByOrg(
    orgIds: string[],
  ): Promise<Map<string, { year: string; president: string | null }>> {
    const rows = await this.db
      .select({
        orgId: acMandates.orgId,
        year: acMandates.mandateYear,
        president: acMandates.presidentName,
      })
      .from(acMandates)
      .where(and(inArray(acMandates.orgId, orgIds), isNull(acMandates.deletedAt)))
      .orderBy(desc(acMandates.mandateYear));

    const out = new Map<string, { year: string; president: string | null }>();
    // Ordered newest first, so the first row per org wins.
    for (const row of rows) if (!out.has(row.orgId)) out.set(row.orgId, row);
    return out;
  }

  private async chartersFor(orgId: string): Promise<CharterSummary> {
    const rows = await this.db
      .select({
        id: acCharters.id,
        status: acCharters.status,
        rejectionReason: acCharters.rejectionReason,
        uploadedAt: acCharters.uploadedAt,
      })
      .from(acCharters)
      .where(and(eq(acCharters.orgId, orgId), isNull(acCharters.deletedAt)))
      .orderBy(desc(acCharters.uploadedAt));
    return summarise(rows);
  }

  private toDto(
    status: CharterStatus,
    orgType: CharterOrgType | null,
    template: { id: string; label: string; docxFilename: string | null } | null,
    charters: {
      activeId: string | null;
      pendingId: string | null;
      lastRejectionReason: string | null;
    },
  ): AcCharterStatusDto {
    return {
      state: status.state,
      orgType,
      requiresCharter: status.requiresCharter,
      expiresOn: status.expiresOn,
      blocksOn: status.blocksOn,
      daysUntilExpiry: status.daysUntilExpiry,
      reason: status.reason,
      writeBlocked: status.writeBlocked,
      templateId: template?.id ?? null,
      templateLabel: template?.label ?? null,
      templateHasDocx: !!template?.docxFilename,
      activeCharterId: charters.activeId,
      pendingCharterId: charters.pendingId,
      lastRejectionReason: charters.lastRejectionReason,
    };
  }
}
