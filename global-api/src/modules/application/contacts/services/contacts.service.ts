import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { contactCategories, type ContactCategory } from "../entities/contact-category.schema";
import { contactEntries, type ContactEntry } from "../entities/contact-entry.schema";
import {
  type ContactCategoryDto,
  type ContactCategoryWithEntriesDto,
  type ContactEntryDto,
  type ContactsTreeDto,
  type CreateContactCategoryDto,
  type CreateContactEntryDto,
  type UpdateContactCategoryDto,
  type UpdateContactEntryDto,
} from "../dto/contacts.dto";
import { normalizeContactFields } from "./contact-fields";

/** EMERGENCY categories sort ahead of STANDARD ones, ties broken by sortOrder. */
function kindRank(kind: ContactCategory["kind"]): number {
  return kind === "EMERGENCY" ? 0 : 1;
}

/**
 * Owns `contact_categories` + `contact_entries` — the "À qui m'adresser ?" help
 * directory. BDE-authored, immediate / unmoderated (the `application` grant); only
 * published rows reach students. Persistence only — auth is enforced by the
 * controllers. Field blocks are sanitised via `normalizeContactFields` on write.
 */
@Injectable()
export class ContactsService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  private toCategoryDto(row: ContactCategory): ContactCategoryDto {
    return {
      id: row.id,
      label: row.label,
      kind: row.kind,
      sortOrder: row.sortOrder,
      isPublished: row.isPublished,
    };
  }

  private toEntryDto(row: ContactEntry): ContactEntryDto {
    return {
      id: row.id,
      categoryId: row.categoryId,
      question: row.question,
      fields: (row.fields ?? []).map((f) => ({
        id: f.id,
        type: f.type,
        label: f.label ?? null,
        value: f.value,
        placeId: f.placeId ?? null,
      })),
      sortOrder: row.sortOrder,
      isPublished: row.isPublished,
    };
  }

  // ── categories (admin) ─────────────────────────────────────────────────────

  async listCategories(): Promise<ContactCategoryDto[]> {
    const rows = await this.db
      .select()
      .from(contactCategories)
      .where(isNull(contactCategories.deletedAt))
      .orderBy(asc(contactCategories.sortOrder), asc(contactCategories.createdAt));
    return rows.map((r) => this.toCategoryDto(r));
  }

  private async findCategoryRaw(id: string): Promise<ContactCategory> {
    const [row] = await this.db
      .select()
      .from(contactCategories)
      .where(and(eq(contactCategories.id, id), isNull(contactCategories.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Catégorie introuvable");
    return row;
  }

  private async nextCategorySortOrder(): Promise<number> {
    const rows = await this.db
      .select({ sortOrder: contactCategories.sortOrder })
      .from(contactCategories)
      .where(isNull(contactCategories.deletedAt));
    return rows.reduce((m, r) => Math.max(m, r.sortOrder), -1) + 1;
  }

  async createCategory(
    dto: CreateContactCategoryDto,
    userSub: string,
  ): Promise<ContactCategoryDto> {
    const [created] = await this.db
      .insert(contactCategories)
      .values({
        label: dto.label,
        kind: dto.kind ?? "STANDARD",
        isPublished: dto.isPublished ?? true,
        sortOrder: await this.nextCategorySortOrder(),
        createdBy: userSub,
      })
      .returning();
    return this.toCategoryDto(created);
  }

  async updateCategory(id: string, dto: UpdateContactCategoryDto): Promise<ContactCategoryDto> {
    await this.findCategoryRaw(id);
    await this.db
      .update(contactCategories)
      .set({
        ...(dto.label !== undefined && { label: dto.label }),
        ...(dto.kind !== undefined && { kind: dto.kind }),
        ...(dto.isPublished !== undefined && { isPublished: dto.isPublished }),
        ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
        updatedAt: new Date(),
      })
      .where(and(eq(contactCategories.id, id), isNull(contactCategories.deletedAt)));
    return this.toCategoryDto(await this.findCategoryRaw(id));
  }

  /** Soft-delete a category AND its entries (the FK is restrict, so cascade here). */
  async removeCategory(id: string): Promise<void> {
    await this.findCategoryRaw(id);
    const now = new Date();
    await this.db.transaction(async (tx) => {
      await tx
        .update(contactEntries)
        .set({ deletedAt: now, updatedAt: now })
        .where(and(eq(contactEntries.categoryId, id), isNull(contactEntries.deletedAt)));
      await tx
        .update(contactCategories)
        .set({ deletedAt: now, updatedAt: now })
        .where(eq(contactCategories.id, id));
    });
  }

  async reorderCategories(orderedIds: string[]): Promise<ContactCategoryDto[]> {
    const rows = await this.db
      .select({ id: contactCategories.id })
      .from(contactCategories)
      .where(isNull(contactCategories.deletedAt));
    this.assertSameSet(
      orderedIds,
      rows.map((r) => r.id),
    );
    const now = new Date();
    await this.db.transaction(async (tx) => {
      for (let i = 0; i < orderedIds.length; i++) {
        await tx
          .update(contactCategories)
          .set({ sortOrder: i, updatedAt: now })
          .where(eq(contactCategories.id, orderedIds[i]));
      }
    });
    return this.listCategories();
  }

  // ── entries (admin) ────────────────────────────────────────────────────────

  async listEntries(categoryId: string): Promise<ContactEntryDto[]> {
    const rows = await this.db
      .select()
      .from(contactEntries)
      .where(and(eq(contactEntries.categoryId, categoryId), isNull(contactEntries.deletedAt)))
      .orderBy(asc(contactEntries.sortOrder), asc(contactEntries.createdAt));
    return rows.map((r) => this.toEntryDto(r));
  }

  private async findEntryRaw(id: string): Promise<ContactEntry> {
    const [row] = await this.db
      .select()
      .from(contactEntries)
      .where(and(eq(contactEntries.id, id), isNull(contactEntries.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Contact introuvable");
    return row;
  }

  private async nextEntrySortOrder(categoryId: string): Promise<number> {
    const rows = await this.db
      .select({ sortOrder: contactEntries.sortOrder })
      .from(contactEntries)
      .where(and(eq(contactEntries.categoryId, categoryId), isNull(contactEntries.deletedAt)));
    return rows.reduce((m, r) => Math.max(m, r.sortOrder), -1) + 1;
  }

  async createEntry(dto: CreateContactEntryDto, userSub: string): Promise<ContactEntryDto> {
    await this.findCategoryRaw(dto.categoryId); // 404 if the category is gone
    const [created] = await this.db
      .insert(contactEntries)
      .values({
        categoryId: dto.categoryId,
        question: dto.question,
        fields: normalizeContactFields(dto.fields),
        isPublished: dto.isPublished ?? true,
        sortOrder: await this.nextEntrySortOrder(dto.categoryId),
        createdBy: userSub,
      })
      .returning();
    return this.toEntryDto(created);
  }

  async updateEntry(id: string, dto: UpdateContactEntryDto): Promise<ContactEntryDto> {
    await this.findEntryRaw(id);
    await this.db
      .update(contactEntries)
      .set({
        ...(dto.question !== undefined && { question: dto.question }),
        ...(dto.fields !== undefined && { fields: normalizeContactFields(dto.fields) }),
        ...(dto.isPublished !== undefined && { isPublished: dto.isPublished }),
        ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
        updatedAt: new Date(),
      })
      .where(and(eq(contactEntries.id, id), isNull(contactEntries.deletedAt)));
    return this.toEntryDto(await this.findEntryRaw(id));
  }

  async removeEntry(id: string): Promise<void> {
    await this.findEntryRaw(id);
    await this.db
      .update(contactEntries)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(contactEntries.id, id));
  }

  async reorderEntries(categoryId: string, orderedIds: string[]): Promise<ContactEntryDto[]> {
    const rows = await this.db
      .select({ id: contactEntries.id })
      .from(contactEntries)
      .where(and(eq(contactEntries.categoryId, categoryId), isNull(contactEntries.deletedAt)));
    this.assertSameSet(
      orderedIds,
      rows.map((r) => r.id),
    );
    const now = new Date();
    await this.db.transaction(async (tx) => {
      for (let i = 0; i < orderedIds.length; i++) {
        await tx
          .update(contactEntries)
          .set({ sortOrder: i, updatedAt: now })
          .where(eq(contactEntries.id, orderedIds[i]));
      }
    });
    return this.listEntries(categoryId);
  }

  // ── public (students) ──────────────────────────────────────────────────────

  /** The whole published tree, EMERGENCY categories first — one cache-able payload. */
  async getPublishedTree(): Promise<ContactsTreeDto> {
    const cats = await this.db
      .select()
      .from(contactCategories)
      .where(and(eq(contactCategories.isPublished, true), isNull(contactCategories.deletedAt)))
      .orderBy(asc(contactCategories.sortOrder), asc(contactCategories.createdAt));
    const ordered = [...cats].sort((a, b) => kindRank(a.kind) - kindRank(b.kind));
    if (ordered.length === 0) return { categories: [] };

    const entries = await this.db
      .select()
      .from(contactEntries)
      .where(
        and(
          inArray(
            contactEntries.categoryId,
            ordered.map((c) => c.id),
          ),
          eq(contactEntries.isPublished, true),
          isNull(contactEntries.deletedAt),
        ),
      )
      .orderBy(asc(contactEntries.sortOrder), asc(contactEntries.createdAt));

    const byCategory = new Map<string, ContactEntryDto[]>();
    for (const e of entries) {
      const list = byCategory.get(e.categoryId);
      if (list) list.push(this.toEntryDto(e));
      else byCategory.set(e.categoryId, [this.toEntryDto(e)]);
    }

    const categories: ContactCategoryWithEntriesDto[] = ordered.map((c) => ({
      ...this.toCategoryDto(c),
      entries: byCategory.get(c.id) ?? [],
    }));
    return { categories };
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private assertSameSet(orderedIds: string[], activeIds: string[]): void {
    const known = new Set(activeIds);
    if (orderedIds.length !== known.size || orderedIds.some((id) => !known.has(id))) {
      throw new BadRequestException("La liste doit contenir exactement les éléments actifs.");
    }
  }
}
