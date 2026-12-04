import { Injectable, NotFoundException } from "@nestjs/common";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { OrgCategoriesService } from "@modules/organizations/services/org-categories.service";
import { AppSubmissionsService } from "./app-submissions.service";
import type { AcDirectoryDetail, AcDirectoryItem, PublicAcItem } from "../dto/ac-directory.dto";
import type { AcDetailPayload, AcProfilePayload } from "../entities/app-submission.schema";

/** Lowercased canonical UUID form — routes `:idOrSlug` to a findById vs findBySlug
 *  lookup (querying the uuid column with a non-uuid string is a DB error). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The student-facing A&C directory for the mobile "Assos & Clubs" page: the
 * non-deleted CLUB/ASSOCIATION orgs, dormant ones included and flagged by
 * `status` (identity from the organizations domain), enriched with their latest
 * APPROVED profile content (logo, description). Pending and rejected edits never
 * appear here.
 */
@Injectable()
export class AcDirectoryService {
  constructor(
    private readonly orgs: OrganizationsService,
    private readonly orgCategories: OrgCategoriesService,
    private readonly submissions: AppSubmissionsService,
  ) {}

  async list(): Promise<AcDirectoryItem[]> {
    const base = await this.orgs.listAcDirectory();
    const ids = base.map((o) => o.id);
    const [live, categories] = await Promise.all([
      this.submissions.getLiveAcProfiles(ids),
      this.orgCategories.getCategoriesForOrgs(ids),
    ]);
    return base.map((o) => {
      const profile = live.get(o.id);
      return {
        id: o.id,
        name: o.name,
        slug: o.slug,
        categories: categories.get(o.id) ?? [],
        type: o.type,
        status: o.status,
        logoUrl: profile?.logoUrl ?? null,
        shortDescription: profile?.shortDescription ?? null,
      };
    });
  }

  /**
   * The public website's A&C list (GENERAL-193): the same orgs as `list`, with
   * both live sections. Every field is picked by name, never spread from a
   * payload or an org row, so nothing beyond `PublicAcItem` can leak.
   */
  async listPublic(): Promise<PublicAcItem[]> {
    const base = await this.orgs.listAcDirectory();
    const ids = base.map((o) => o.id);
    const [profiles, details, categories] = await Promise.all([
      this.submissions.getLiveSections(ids, "AC_PROFILE"),
      this.submissions.getLiveSections(ids, "AC_DETAIL"),
      this.orgCategories.getCategoriesForOrgs(ids),
    ]);
    return base.map((o) => {
      const profile = profiles.get(o.id);
      const detail = details.get(o.id);
      // Safe narrow: getLiveSections filters by the requested kind.
      const card = profile?.payload as AcProfilePayload | undefined;
      const det = detail?.payload as AcDetailPayload | undefined;
      const published = [profile?.publishedAt, detail?.publishedAt]
        .filter((d): d is Date => d instanceof Date)
        .sort((a, b) => b.getTime() - a.getTime())[0];
      return {
        slug: o.slug,
        name: o.name,
        type: o.type,
        status: o.status,
        themes: (categories.get(o.id) ?? []).map(({ slug, name }) => ({ slug, name })),
        logoUrl: card?.logoUrl ?? null,
        shortDescription: card?.shortDescription ?? null,
        links: (card?.links ?? []).map(({ kind, url }) => ({ kind, url })),
        coverUrl: det?.coverUrl ?? null,
        mainText: det ? (det.mainText ?? "") : null,
        images: det?.images ?? [],
        publishedAt: published?.toISOString() ?? null,
      };
    });
  }

  /**
   * One A&C's detail page (opened from a directory card): the live card content
   * (logo, short description) plus the live detail content (carousel + main text).
   * Accepts the org id (uuid) or slug. 404s for anything that isn't a live
   * (non-deleted) CLUB/ASSOCIATION, so non-A&C orgs (e.g. the BDE umbrella) stay
   * private. A dormant org still resolves, with `status: "ARCHIVED"`.
   */
  async detail(idOrSlug: string): Promise<AcDirectoryDetail> {
    const org = UUID_RE.test(idOrSlug)
      ? await this.orgs.findById(idOrSlug).catch(() => null)
      : await this.orgs.findBySlug(idOrSlug);
    if (!org || (org.type !== "CLUB" && org.type !== "ASSOCIATION")) {
      throw new NotFoundException("Association ou club introuvable.");
    }
    const [profile, detail, categories] = await Promise.all([
      this.submissions.getLiveSection(org.id, "AC_PROFILE"),
      this.submissions.getLiveSection(org.id, "AC_DETAIL"),
      this.orgCategories.getCategoriesForOrgs([org.id]),
    ]);
    // Safe narrow: getLiveSection filters by the requested kind.
    const card = profile as AcProfilePayload | null;
    const det = detail as AcDetailPayload | null;
    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      categories: categories.get(org.id) ?? [],
      type: org.type,
      status: org.status,
      logoUrl: card?.logoUrl ?? null,
      shortDescription: card?.shortDescription ?? null,
      images: det?.images ?? [],
      mainText: det?.mainText ?? "",
    };
  }
}
