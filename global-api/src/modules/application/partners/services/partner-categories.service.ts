import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { partnerCategories, type PartnerCategory } from "../entities/partner-category.schema";
import {
  CategoryListStatus,
  CreatePartnerCategoryDto,
  UpdatePartnerCategoryDto,
} from "../dto/partner-category.dto";

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Owns `partner_categories` — the BDE-managed master list of partner categories
 * (the mobile filter chips). CRUD + archive/restore, soft-deleted by convention.
 * `slug` is immutable (the mobile filter key), so `update` only touches
 * name/sortOrder. Writes are audited by the controller's @Audit decorator.
 * Direct mirror of PlaceCategoriesService.
 */
@Injectable()
export class PartnerCategoriesService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async list(status: CategoryListStatus = CategoryListStatus.ACTIVE): Promise<PartnerCategory[]> {
    const conditions: SQL[] = [];
    if (status === CategoryListStatus.ACTIVE) conditions.push(isNull(partnerCategories.deletedAt));
    else if (status === CategoryListStatus.ARCHIVED)
      conditions.push(isNotNull(partnerCategories.deletedAt));
    return this.db
      .select()
      .from(partnerCategories)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(asc(partnerCategories.sortOrder), asc(partnerCategories.name));
  }

  /** Active category by id (404 if missing or archived). */
  async findById(id: string): Promise<PartnerCategory> {
    const [row] = await this.db
      .select()
      .from(partnerCategories)
      .where(and(eq(partnerCategories.id, id), isNull(partnerCategories.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Catégorie ${id} introuvable`);
    return row;
  }

  private async nextSortOrder(): Promise<number> {
    const [row] = await this.db
      .select({ max: sql<number>`coalesce(max(${partnerCategories.sortOrder}), -1)::int` })
      .from(partnerCategories);
    return (row?.max ?? -1) + 1;
  }

  async create(dto: CreatePartnerCategoryDto): Promise<PartnerCategory> {
    const slug = dto.slug ?? slugify(dto.name);
    if (!slug) throw new BadRequestException("Impossible de générer un slug à partir du nom");
    const sortOrder = dto.sortOrder ?? (await this.nextSortOrder());
    try {
      const [row] = await this.db
        .insert(partnerCategories)
        .values({ name: dto.name, slug, sortOrder })
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException(
          "Une catégorie avec ce nom ou ce slug existe déjà (peut-être archivée, pensez à la restaurer).",
        );
      }
      throw err;
    }
  }

  /** Rename / reorder only — the slug is immutable (the mobile filter key). */
  async update(id: string, dto: UpdatePartnerCategoryDto): Promise<PartnerCategory> {
    await this.findById(id);
    try {
      const [row] = await this.db
        .update(partnerCategories)
        .set({
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
          updatedAt: new Date(),
        })
        .where(and(eq(partnerCategories.id, id), isNull(partnerCategories.deletedAt)))
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException(`Une catégorie « ${dto.name ?? ""} » existe déjà`);
      }
      throw err;
    }
  }

  async archive(id: string): Promise<PartnerCategory> {
    await this.findById(id);
    const [row] = await this.db
      .update(partnerCategories)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(partnerCategories.id, id))
      .returning();
    return row;
  }

  async restore(id: string): Promise<PartnerCategory> {
    try {
      const [row] = await this.db
        .update(partnerCategories)
        .set({ deletedAt: null, updatedAt: new Date() })
        .where(eq(partnerCategories.id, id))
        .returning();
      if (!row) throw new NotFoundException(`Catégorie ${id} introuvable`);
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException(
          "Une catégorie active porte déjà ce nom ; renommez-la avant de restaurer.",
        );
      }
      throw err;
    }
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}
