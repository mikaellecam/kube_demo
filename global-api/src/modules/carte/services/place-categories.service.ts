import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { placeCategories, type PlaceCategory } from "../entities/place-category.schema";
import {
  CategoryListStatus,
  CreatePlaceCategoryDto,
  UpdatePlaceCategoryDto,
} from "../dto/place-category.dto";

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Owns `place_categories` — the BDI-managed master list of campus-map place
 * categories (the filter chips). CRUD + archive/restore, soft-deleted by
 * convention. `slug` is immutable (the mobile filter key), so `update` only
 * touches name/sortOrder and the map badge (icon/color/featured). Writes are audited by the controller's @Audit decorator.
 * Direct mirror of AcCategoriesService.
 */
@Injectable()
export class PlaceCategoriesService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  async list(status: CategoryListStatus = CategoryListStatus.ACTIVE): Promise<PlaceCategory[]> {
    const conditions: SQL[] = [];
    if (status === CategoryListStatus.ACTIVE) conditions.push(isNull(placeCategories.deletedAt));
    else if (status === CategoryListStatus.ARCHIVED)
      conditions.push(isNotNull(placeCategories.deletedAt));
    return this.db
      .select()
      .from(placeCategories)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(asc(placeCategories.sortOrder), asc(placeCategories.name));
  }

  /** Active category by id (404 if missing or archived). */
  async findById(id: string): Promise<PlaceCategory> {
    const [row] = await this.db
      .select()
      .from(placeCategories)
      .where(and(eq(placeCategories.id, id), isNull(placeCategories.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Catégorie ${id} introuvable`);
    return row;
  }

  private async nextSortOrder(): Promise<number> {
    const [row] = await this.db
      .select({ max: sql<number>`coalesce(max(${placeCategories.sortOrder}), -1)::int` })
      .from(placeCategories);
    return (row?.max ?? -1) + 1;
  }

  async create(dto: CreatePlaceCategoryDto): Promise<PlaceCategory> {
    const slug = dto.slug ?? slugify(dto.name);
    if (!slug) throw new BadRequestException("Impossible de générer un slug à partir du nom");
    const sortOrder = dto.sortOrder ?? (await this.nextSortOrder());
    try {
      const [row] = await this.db
        .insert(placeCategories)
        .values({
          name: dto.name,
          slug,
          sortOrder,
          ...(dto.icon !== undefined && { icon: dto.icon }),
          ...(dto.color !== undefined && { color: dto.color }),
          ...(dto.featured !== undefined && { featured: dto.featured }),
        })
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

  /** Rename / reorder / restyle — the slug is immutable (the mobile filter key). */
  async update(id: string, dto: UpdatePlaceCategoryDto): Promise<PlaceCategory> {
    await this.findById(id);
    try {
      const [row] = await this.db
        .update(placeCategories)
        .set({
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
          ...(dto.icon !== undefined && { icon: dto.icon }),
          ...(dto.color !== undefined && { color: dto.color }),
          ...(dto.featured !== undefined && { featured: dto.featured }),
          updatedAt: new Date(),
        })
        .where(and(eq(placeCategories.id, id), isNull(placeCategories.deletedAt)))
        .returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException(`Une catégorie « ${dto.name ?? ""} » existe déjà`);
      }
      throw err;
    }
  }

  async archive(id: string): Promise<PlaceCategory> {
    await this.findById(id);
    const [row] = await this.db
      .update(placeCategories)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(placeCategories.id, id))
      .returning();
    return row;
  }

  async restore(id: string): Promise<PlaceCategory> {
    try {
      const [row] = await this.db
        .update(placeCategories)
        .set({ deletedAt: null, updatedAt: new Date() })
        .where(eq(placeCategories.id, id))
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
