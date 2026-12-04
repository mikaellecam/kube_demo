import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, count, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { toIsoDate } from "@common/auth/charter-access";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { acMandates } from "@modules/organizations/entities/ac-mandate.schema";
import { OFFICER_UNNAMED } from "@modules/organizations/dto/ac-mandate.dto";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import { orgCategories } from "@modules/organizations/entities/org-category.schema";
import { acPoles } from "@modules/ac-structure/entities/ac-pole.schema";
import { places } from "@modules/carte/entities/place.schema";
import { AppSubmissionsService } from "@modules/application/content/services/app-submissions.service";
import { acDocuments } from "../entities/ac-document.schema";
import {
  acDocumentCategories,
  STATUTS_CATEGORY_SLUG,
} from "../entities/ac-document-category.schema";
import { AcCharterStatusService } from "./ac-charter-status.service";
import type { AcSetupDto } from "../dto/ac-setup.dto";

/**
 * The A&C onboarding checklist, answered in one request.
 *
 * The dashboard assembled this from eight parallel queries, one per task. That
 * is eight round trips to render one card, on the page an association lands on
 * first, and it grew by one every time a task was added.
 *
 * The fiche goes through `AppSubmissionsService.getLiveSection` rather than
 * reading `app_submissions` here, because "live" is a real rule (the most recent
 * APPROVED row per kind and org) that belongs to the module that owns it. The
 * rest are counts and existence checks, which are reads of a shape a join
 * already does elsewhere in this codebase.
 */
/**
 * Whether the term has a trésorier of its own.
 *
 * A filled column is not enough: when the BDE names a président, the org's first
 * mandate is created with the trésorier seat parked on `OFFICER_UNNAMED`, because
 * a mandate may not carry an empty officer or its own PATCH refuses every later
 * edit. Reading that as "done" is what let a whole term run with nobody to
 * validate the org's money, since the checklist never asked.
 *
 * A typed name with no account still counts: the officer exists, they just have
 * no login yet, and `hasUnlinkedOfficer` on the mandate is what says so.
 */
export function treasurerNamed(
  mandate: { treasurerMembershipId: string | null; treasurerName: string | null } | null,
): boolean {
  if (!mandate) return false;
  if (mandate.treasurerMembershipId) return true;
  const name = mandate.treasurerName?.trim();
  return !!name && name !== OFFICER_UNNAMED;
}

/**
 * Whether the org has filed its statuts.
 *
 * Read from the category, whatever the scope. This used to be "any PERMANENT
 * document", but the upload dialog opens on MANDATE with the current term
 * preselected, so statuts filed the obvious way never ticked the task, while a
 * permanent règlement intérieur did. `systemLocked` stays excluded although the
 * charter files into a category of its own: the charter's filing must never
 * stand in for the statuts, and that should not rest on a slug alone.
 */
export function statutsFiled(
  documents: { categorySlug: string; systemLocked: boolean }[],
): boolean {
  return documents.some((d) => d.categorySlug === STATUTS_CATEGORY_SLUG && !d.systemLocked);
}

@Injectable()
export class AcSetupService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly charterStatus: AcCharterStatusService,
    private readonly submissions: AppSubmissionsService,
  ) {}

  async forOrg(orgId: string): Promise<AcSetupDto> {
    const [org] = await this.db
      .select({
        id: organizations.id,
        name: organizations.name,
        type: organizations.type,
        contactEmail: organizations.contactEmail,
      })
      .from(organizations)
      .where(and(eq(organizations.id, orgId), isNull(organizations.deletedAt)))
      .limit(1);
    if (!org) throw new NotFoundException("Organisation introuvable");

    const today = toIsoDate(new Date());

    const [mandates, members, categories, poles, place, fiche, documents, charter] =
      await Promise.all([
        this.db
          .select({
            id: acMandates.id,
            mandateYear: acMandates.mandateYear,
            passationDate: acMandates.passationDate,
            rosterCarriedAt: acMandates.rosterCarriedAt,
            treasurerMembershipId: acMandates.treasurerMembershipId,
            treasurerName: acMandates.treasurerName,
          })
          .from(acMandates)
          .where(and(eq(acMandates.orgId, orgId), isNull(acMandates.deletedAt))),
        // Counted PER MANDATE rather than as one total. Once the passation batch
        // carries an effectif forward, an org has live rows in two mandates, and a
        // single total would report "Ajouter les membres" as done for a brand new
        // bureau on the strength of last year's roster.
        this.db
          .select({ mandateYear: orgMemberships.mandateYear, total: count() })
          .from(orgMemberships)
          .where(and(eq(orgMemberships.orgId, orgId), isNull(orgMemberships.archivedAt)))
          .groupBy(orgMemberships.mandateYear),
        this.db
          .select({ total: count() })
          .from(orgCategories)
          .where(eq(orgCategories.orgId, orgId)),
        this.db
          .select({ total: count() })
          .from(acPoles)
          .where(and(eq(acPoles.orgId, orgId), isNull(acPoles.deletedAt))),
        this.db
          .select({ id: places.id })
          .from(places)
          .where(and(eq(places.orgId, orgId), isNull(places.deletedAt)))
          .limit(1),
        this.submissions.getLiveSection(orgId, "AC_PROFILE"),
        this.db
          .select({
            categorySlug: acDocumentCategories.slug,
            systemLocked: acDocuments.systemLocked,
            mandateId: acDocuments.mandateId,
            copiedFromId: acDocuments.copiedFromId,
          })
          .from(acDocuments)
          .innerJoin(acDocumentCategories, eq(acDocumentCategories.id, acDocuments.categoryId))
          .where(and(eq(acDocuments.orgId, orgId), isNull(acDocuments.deletedAt))),
        this.charterStatus.forOrg(orgId),
      ]);

    // A term is running while its handover has not happened. Derived, exactly as
    // it is everywhere else, so this page cannot disagree with the mandate list.
    const current = mandates.find((m) => !m.passationDate || m.passationDate >= today) ?? null;
    // Mirrors AcPassationService.state: the org's LATEST term, its handover
    // arrived, its roster not yet carried. Derived here rather than injected so
    // this payload stays one query set.
    const latest = mandates.reduce<(typeof mandates)[number] | null>(
      (acc, m) => (acc && acc.mandateYear > m.mandateYear ? acc : m),
      null,
    );
    const passationOpen =
      !!latest?.passationDate && latest.passationDate <= today && !latest.rosterCarriedAt;
    const withDocuments = new Set(
      documents.map((d) => d.mandateId).filter((id): id is string => !!id),
    );

    const card = fiche as { logoUrl?: string | null; shortDescription?: string | null } | null;

    return {
      orgId: org.id,
      orgName: org.name,
      orgType: org.type,
      hasContactEmail: !!org.contactEmail,
      hasCurrentMandate: !!current,
      // A named trésorier, not merely a filled column: the bootstrap parks
      // OFFICER_UNNAMED there so the row is valid, and treating that as done is
      // what let a whole mandate run without anybody to validate its money.
      hasTreasurer: treasurerNamed(current),
      hasPassationDate: !!current?.passationDate,
      passationOpen,
      poleCount: Number(poles[0]?.total ?? 0),
      memberCount: current
        ? Number(members.find((m) => m.mandateYear === current.mandateYear)?.total ?? 0)
        : members.reduce((sum, m) => sum + Number(m.total), 0),
      hasFiche: !!card?.logoUrl && !!card?.shortDescription,
      categoryCount: Number(categories[0]?.total ?? 0),
      hasPlace: place.length > 0,
      hasStatuts: statutsFiled(documents),
      canCarryForward: mandates.some((m) => m.id !== current?.id && withDocuments.has(m.id)),
      hasCarriedDocuments: documents.some((d) => d.copiedFromId !== null),
      charter,
    };
  }
}
