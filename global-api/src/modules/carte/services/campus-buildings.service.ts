import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import {
  campusBuildings,
  type BuildingGeometry,
  type CampusBuilding,
} from "../entities/campus-building.schema";
import {
  BuildingCategory,
  type BuildingFeature,
  type BuildingFeatureCollection,
  type CreateCampusBuildingDto,
  type UpdateCampusBuildingDto,
} from "../dto/campus-building.dto";

/**
 * Owns `campus_buildings` — the curated campus footprints + their highlight
 * category. The map (mobile + dashboard) reads `listPublic()` at runtime, so the
 * basemap can be regenerated independently. BDI classifies (update) and prunes
 * (remove); geometry is seeded from OSM and not edited here.
 */
@Injectable()
export class CampusBuildingsService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  private toFeature(row: CampusBuilding): BuildingFeature {
    return {
      type: "Feature",
      id: row.id,
      properties: { id: row.id, name: row.name, category: row.category as BuildingCategory },
      geometry: row.geometry,
    };
  }

  /** All active buildings as a GeoJSON FeatureCollection (map feed + admin map). */
  async listPublic(): Promise<BuildingFeatureCollection> {
    const rows = await this.db
      .select()
      .from(campusBuildings)
      .where(isNull(campusBuildings.deletedAt))
      .orderBy(asc(campusBuildings.name));
    return { type: "FeatureCollection", features: rows.map((r) => this.toFeature(r)) };
  }

  private async findActive(id: string): Promise<CampusBuilding> {
    const [row] = await this.db
      .select()
      .from(campusBuildings)
      .where(and(eq(campusBuildings.id, id), isNull(campusBuildings.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Bâtiment introuvable");
    return row;
  }

  /** Register a building captured from the basemap (default category OTHER). */
  async create(dto: CreateCampusBuildingDto): Promise<BuildingFeature> {
    const g = dto.geometry;
    if (g?.type !== "Polygon" && g?.type !== "MultiPolygon") {
      throw new BadRequestException("Géométrie invalide.");
    }
    const [row] = await this.db
      .insert(campusBuildings)
      .values({
        geometry: g,
        name: dto.name ?? null,
        category: dto.category ?? BuildingCategory.OTHER,
      })
      .returning();
    return this.toFeature(row);
  }

  async update(id: string, dto: UpdateCampusBuildingDto): Promise<BuildingFeature> {
    await this.findActive(id);
    const [row] = await this.db
      .update(campusBuildings)
      .set({
        ...(dto.category !== undefined && { category: dto.category }),
        ...(dto.name !== undefined && { name: dto.name || null }),
        updatedAt: new Date(),
      })
      .where(and(eq(campusBuildings.id, id), isNull(campusBuildings.deletedAt)))
      .returning();
    return this.toFeature(row);
  }

  /** Remove a building from the map (soft delete — reversible via restore). */
  async remove(id: string): Promise<void> {
    await this.findActive(id);
    await this.db
      .update(campusBuildings)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(campusBuildings.id, id));
  }

  /**
   * Merge split footprints into `id`: set its geometry to the combined shape
   * (computed client-side) and remove the absorbed buildings. One transaction.
   */
  async merge(
    id: string,
    absorbedIds: string[],
    geometry: BuildingGeometry,
  ): Promise<BuildingFeature> {
    if (geometry?.type !== "Polygon" && geometry?.type !== "MultiPolygon") {
      throw new BadRequestException("Géométrie fusionnée invalide.");
    }
    const toAbsorb = absorbedIds.filter((a) => a !== id);
    if (toAbsorb.length === 0) throw new BadRequestException("Aucun bâtiment à fusionner.");
    await this.findActive(id);

    const result = await this.db.transaction(async (tx) => {
      const now = new Date();
      const [target] = await tx
        .update(campusBuildings)
        .set({ geometry, updatedAt: now })
        .where(and(eq(campusBuildings.id, id), isNull(campusBuildings.deletedAt)))
        .returning();
      await tx
        .update(campusBuildings)
        .set({ deletedAt: now, updatedAt: now })
        .where(and(inArray(campusBuildings.id, toAbsorb), isNull(campusBuildings.deletedAt)));
      return target;
    });
    return this.toFeature(result);
  }

  async restore(id: string): Promise<BuildingFeature> {
    const [row] = await this.db
      .update(campusBuildings)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(eq(campusBuildings.id, id))
      .returning();
    if (!row) throw new NotFoundException("Bâtiment introuvable");
    return this.toFeature(row);
  }
}
