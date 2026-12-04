import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { acCategories, type AcCategory } from "../entities/ac-category.schema";
import {
  CategoryListStatus,
  CreateAcCategoryDto,
  UpdateAcCategoryDto,
} from "../dto/ac-category.dto";

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Owns `ac_categories` — the BDI-managed master list of A&C themes. CRUD +
 * archive/restore, soft-deleted by convention. `slug` is immutable (the mobile
 * filter key), so `update` only touches name/sortOrder. Writes are audited by
 * the controller's @Audit decorator.
 */
@Injectable()
export class AcCategoriesService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async list(status: CategoryListStatus = CategoryListStatus.ACTIVE): Promise<AcCategory[]> {
    const conditions: SQL[] = [];
    if (status === CategoryListStatus.ACTIVE) conditions.push(isNull(acCategories.deletedAt));
    else if (status === CategoryListStatus.ARCHIVED)
      conditions.push(isNotNull(acCategories.deletedAt));
    return this.db
      .select()
      .from(acCategories)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(asc(acCategories.sortOrder), asc(acCategories.name));
  }

  /** Active category by id (404 if missing or archived). */
  async findById(id: string): Promise<AcCategory> {
    const [row] = await this.db
      .select()
      .from(acCategories)
      .where(and(eq(acCategories.id, id), isNull(acCategories.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Catégorie ${id} introuvable`);
    return row;
  }

  private async nextSortOrder(): Promise<number> {
    const [row] = await this.db
      .select({ max: sql<number>`coalesce(max(${acCategories.sortOrder}), -1)::int` })
      .from(acCategories);
    return (row?.max ?? -1) + 1;
  }

  async create(dto: CreateAcCategoryDto): Promise<AcCategory> {
    const slug = dto.slug ?? slugify(dto.name);
    if (!slug) throw new BadRequestException("Impossible de générer un slug à partir du nom");
    const sortOrder = dto.sortOrder ?? (await this.nextSortOrder());
    try {
      const [row] = await this.db
        .insert(acCategories)
        .values({ name: dto.name, slug, sortOrder })
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException(
          `Une catégorie avec ce nom ou ce slug existe déjà (peut-être archivée — pensez à la restaurer).`,
        );
      }
      throw err;
    }
  }

  /** Rename / reorder only — the slug is immutable (the mobile filter key). */
  async update(id: string, dto: UpdateAcCategoryDto): Promise<AcCategory> {
    await this.findById(id);
    try {
      const [row] = await this.db
        .update(acCategories)
        .set({
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
          updatedAt: new Date(),
        })
        .where(and(eq(acCategories.id, id), isNull(acCategories.deletedAt)))
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException(`Une catégorie « ${dto.name ?? ""} » existe déjà`);
      }
      throw err;
    }
  }

  async archive(id: string): Promise<AcCategory> {
    await this.findById(id);
    const [row] = await this.db
      .update(acCategories)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(acCategories.id, id))
      .returning();
    return row;
  }

  async restore(id: string): Promise<AcCategory> {
    try {
      const [row] = await this.db
        .update(acCategories)
        .set({ deletedAt: null, updatedAt: new Date() })
        .where(eq(acCategories.id, id))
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
