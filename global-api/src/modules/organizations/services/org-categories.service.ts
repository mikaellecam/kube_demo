import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { acCategories } from "../entities/ac-category.schema";
import { orgCategories } from "../entities/org-category.schema";
import { organizations } from "../entities/organization.schema";
import type { CategoryRef } from "../dto/ac-directory.dto";

/** Maximum number of themes a single A&C may carry. */
export const MAX_ORG_CATEGORIES = 3;

/**
 * Owns `org_categories` — which themes an A&C belongs to. A live row means
 * assigned; `setForOrg` reconciles to a target set (soft-delete the dropped,
 * upsert/restore the kept — mirrors `SubscriptionsService.setSubscriptions`).
 * Capped at {@link MAX_ORG_CATEGORIES} active themes per org. Ownership/auth is
 * enforced by the controller; this service is persistence + validation.
 */
@Injectable()
export class OrgCategoriesService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  private async assertOrgExists(orgId: string): Promise<void> {
    const [row] = await this.db
      .select({ id: organizations.id })
      .from(organizations)
      .where(and(eq(organizations.id, orgId), isNull(organizations.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Organization ${orgId} not found`);
  }

  /** The org's currently-assigned themes (active only), in display order. */
  async getForOrg(orgId: string): Promise<CategoryRef[]> {
    return this.db
      .select({ id: acCategories.id, slug: acCategories.slug, name: acCategories.name })
      .from(orgCategories)
      .innerJoin(acCategories, eq(orgCategories.categoryId, acCategories.id))
      .where(
        and(
          eq(orgCategories.orgId, orgId),
          isNull(orgCategories.deletedAt),
          isNull(acCategories.deletedAt),
        ),
      )
      .orderBy(asc(acCategories.sortOrder), asc(acCategories.name));
  }

  /** Themes per org for a batch of orgs — one query for the mobile directory. */
  async getCategoriesForOrgs(orgIds: string[]): Promise<Map<string, CategoryRef[]>> {
    const map = new Map<string, CategoryRef[]>();
    if (orgIds.length === 0) return map;
    const rows = await this.db
      .select({
        orgId: orgCategories.orgId,
        id: acCategories.id,
        slug: acCategories.slug,
        name: acCategories.name,
      })
      .from(orgCategories)
      .innerJoin(acCategories, eq(orgCategories.categoryId, acCategories.id))
      .where(
        and(
          inArray(orgCategories.orgId, orgIds),
          isNull(orgCategories.deletedAt),
          isNull(acCategories.deletedAt),
        ),
      )
      .orderBy(asc(acCategories.sortOrder), asc(acCategories.name));
    for (const row of rows) {
      const list = map.get(row.orgId) ?? [];
      list.push({ id: row.id, slug: row.slug, name: row.name });
      map.set(row.orgId, list);
    }
    return map;
  }

  /**
   * Replace an org's full theme set: soft-delete the deselected, upsert/restore
   * the selected. Rejects >{@link MAX_ORG_CATEGORIES} or any unknown/archived id.
   * Returns the resulting set.
   */
  async setForOrg(orgId: string, categoryIds: string[]): Promise<CategoryRef[]> {
    const unique = [...new Set(categoryIds)];
    if (unique.length > MAX_ORG_CATEGORIES) {
      throw new BadRequestException(
        `Une organisation peut avoir au maximum ${MAX_ORG_CATEGORIES} catégories.`,
      );
    }
    await this.assertOrgExists(orgId);

    if (unique.length > 0) {
      const found = await this.db
        .select({ id: acCategories.id })
        .from(acCategories)
        .where(and(inArray(acCategories.id, unique), isNull(acCategories.deletedAt)));
      if (found.length !== unique.length) {
        throw new BadRequestException("Une ou plusieurs catégories sont inconnues ou archivées.");
      }
    }

    const now = new Date();
    await this.db.transaction(async (tx) => {
      await tx
        .update(orgCategories)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(orgCategories.orgId, orgId),
            isNull(orgCategories.deletedAt),
            unique.length ? notInArray(orgCategories.categoryId, unique) : undefined,
          ),
        );
      if (unique.length) {
        await tx
          .insert(orgCategories)
          .values(unique.map((categoryId) => ({ orgId, categoryId })))
          .onConflictDoUpdate({
            target: [orgCategories.orgId, orgCategories.categoryId],
            set: { deletedAt: null, updatedAt: now },
          });
      }
    });

    return this.getForOrg(orgId);
  }
}
