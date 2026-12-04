import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { acDocumentCategories } from "../entities/ac-document-category.schema";
import { acDocuments } from "../entities/ac-document.schema";

export interface AcDocumentCategoryDto {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  sortOrder: number;
  isSystem: boolean;
}

/**
 * The BDE-curated vocabulary of document types.
 *
 * Curated, not imposed. The Documents module is optional and unpoliced, so this
 * list exists only so an association filing paperwork does not have to invent
 * the words. Archiving a category hides it from the pickers while existing
 * filings keep pointing at it.
 */
@Injectable()
export class AcDocumentCategoriesService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async list(): Promise<AcDocumentCategoryDto[]> {
    return this.db
      .select({
        id: acDocumentCategories.id,
        name: acDocumentCategories.name,
        slug: acDocumentCategories.slug,
        description: acDocumentCategories.description,
        sortOrder: acDocumentCategories.sortOrder,
        isSystem: acDocumentCategories.isSystem,
      })
      .from(acDocumentCategories)
      .where(isNull(acDocumentCategories.deletedAt))
      .orderBy(asc(acDocumentCategories.sortOrder), asc(acDocumentCategories.name));
  }

  /** Resolve a slug the application itself depends on ("charte", "autre"). */
  async requireBySlug(slug: string): Promise<AcDocumentCategoryDto> {
    const [row] = await this.db
      .select()
      .from(acDocumentCategories)
      .where(and(eq(acDocumentCategories.slug, slug), isNull(acDocumentCategories.deletedAt)))
      .limit(1);
    if (!row) {
      // Seeded by migration 0079 and undeletable via the API, so this is a
      // repair-the-data situation rather than anything a caller can fix.
      throw new NotFoundException(`Catégorie de document « ${slug} » introuvable`);
    }
    return this.toDto(row);
  }

  async requireById(id: string): Promise<AcDocumentCategoryDto> {
    const [row] = await this.db
      .select()
      .from(acDocumentCategories)
      .where(and(eq(acDocumentCategories.id, id), isNull(acDocumentCategories.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Catégorie ${id} introuvable`);
    return this.toDto(row);
  }

  async create(input: {
    name: string;
    slug: string;
    description?: string | null;
    sortOrder?: number;
  }): Promise<AcDocumentCategoryDto> {
    const [created] = await this.db
      .insert(acDocumentCategories)
      .values({
        name: input.name,
        slug: input.slug,
        description: input.description ?? null,
        sortOrder: input.sortOrder ?? 0,
      })
      .returning()
      .catch((err: unknown) => {
        throw this.translate(err, input.name, input.slug);
      });
    return this.toDto(created);
  }

  async update(
    id: string,
    input: { name?: string; description?: string | null; sortOrder?: number },
  ): Promise<AcDocumentCategoryDto> {
    const existing = await this.requireById(id);
    const patch: Partial<typeof acDocumentCategories.$inferInsert> = { updatedAt: new Date() };
    if (input.name !== undefined) patch.name = input.name;
    if (input.description !== undefined) patch.description = input.description ?? null;
    if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder;

    // The slug is never patchable: it is the immutable key code branches on, and
    // renaming it would silently detach the charter workflow from its category.
    const [updated] = await this.db
      .update(acDocumentCategories)
      .set(patch)
      .where(eq(acDocumentCategories.id, id))
      .returning()
      .catch((err: unknown) => {
        throw this.translate(err, input.name ?? existing.name, existing.slug);
      });
    return this.toDto(updated);
  }

  async archive(id: string): Promise<{ id: string }> {
    const existing = await this.requireById(id);
    if (existing.isSystem) {
      throw new BadRequestException(
        `La catégorie « ${existing.name} » est utilisée par la plateforme et ne peut pas être supprimée.`,
      );
    }
    const [inUse] = await this.db
      .select({ id: acDocuments.id })
      .from(acDocuments)
      .where(and(eq(acDocuments.categoryId, id), isNull(acDocuments.deletedAt)))
      .limit(1);
    if (inUse) {
      // Archiving would hide it from the pickers, which is fine, but the
      // documents already filed under it would keep referencing an invisible
      // category. Say so rather than leaving a confusing blank in the list.
      throw new BadRequestException(
        `La catégorie « ${existing.name} » est utilisée par des documents existants.`,
      );
    }
    await this.db
      .update(acDocumentCategories)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(acDocumentCategories.id, id));
    return { id };
  }

  private translate(err: unknown, name: string, slug: string): Error {
    if ((err as { code?: string }).code === "23505") {
      return new BadRequestException(
        `Une catégorie porte déjà ce nom ou cet identifiant (« ${name} », « ${slug} »).`,
      );
    }
    return err as Error;
  }

  private toDto(row: typeof acDocumentCategories.$inferSelect): AcDocumentCategoryDto {
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      description: row.description,
      sortOrder: row.sortOrder,
      isSystem: row.isSystem,
    };
  }
}
