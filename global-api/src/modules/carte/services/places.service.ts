import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, inArray, isNull, notInArray, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { AppSubmissionsService } from "@modules/application/content/services/app-submissions.service";
import { FilesService } from "@common/files/files.service";
import { places, type Place } from "../entities/place.schema";
import { placeCategories } from "../entities/place-category.schema";
import { placeCategoryLinks } from "../entities/place-category-link.schema";
import {
  MAX_PLACE_CATEGORIES,
  PlaceSourceFilter,
  type AcOrgPlaceDto,
  type CreatePlaceDto,
  type PlaceAdminDto,
  type PlaceCategoryRefDto,
  type PlaceDto,
  type PlaceListQueryDto,
  type UpdatePlaceDto,
  type UpsertMyPlaceDto,
} from "../dto/place.dto";

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}

/** Identity + live-fiche content resolved for a batch of A&C orgs. */
interface AcContext {
  /** Active CLUB/ASSOCIATION orgs only — keyed by orgId. */
  names: Map<string, { name: string; slug: string }>;
  profiles: Map<string, { logoUrl: string | null; shortDescription: string | null }>;
}

const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/**
 * Owns `places` + `place_category_links`. Two kinds of marker live here:
 *  - BDI standalone places (buildings, cafés, bars, partners…) — authored directly.
 *  - A&C locations (`source = 'AC'`) — one active pin per org, set immediately by
 *    the A&C from the dashboard; name/logo/short description are resolved from the
 *    org + its latest APPROVED AC_PROFILE at read time (no duplicate authoring).
 *
 * Ownership/auth is enforced by the controllers; this service is persistence +
 * the AC content resolution. Reads inject OrganizationsService (identity) and
 * AppSubmissionsService (live fiche), per the module-ownership rule.
 */
@Injectable()
export class PlacesService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly orgs: OrganizationsService,
    private readonly submissions: AppSubmissionsService,
    private readonly files: FilesService,
  ) {}

  // ── shared resolution ────────────────────────────────────────────────────

  /** Active categories per place — one query for a batch. */
  private async getCategoriesForPlaces(
    placeIds: string[],
  ): Promise<Map<string, PlaceCategoryRefDto[]>> {
    const map = new Map<string, PlaceCategoryRefDto[]>();
    if (placeIds.length === 0) return map;
    const rows = await this.db
      .select({
        placeId: placeCategoryLinks.placeId,
        id: placeCategories.id,
        slug: placeCategories.slug,
        name: placeCategories.name,
        icon: placeCategories.icon,
        color: placeCategories.color,
        featured: placeCategories.featured,
      })
      .from(placeCategoryLinks)
      .innerJoin(placeCategories, eq(placeCategoryLinks.categoryId, placeCategories.id))
      .where(
        and(
          inArray(placeCategoryLinks.placeId, placeIds),
          isNull(placeCategoryLinks.deletedAt),
          isNull(placeCategories.deletedAt),
        ),
      )
      .orderBy(asc(placeCategories.sortOrder), asc(placeCategories.name));
    for (const row of rows) {
      const list = map.get(row.placeId) ?? [];
      const { placeId: _placeId, ...ref } = row;
      list.push(ref);
      map.set(row.placeId, list);
    }
    return map;
  }

  /** Org identity (active A&C only) + live fiche content for the AC places' orgs. */
  private async resolveAcContext(orgIds: string[]): Promise<AcContext> {
    const names = new Map<string, { name: string; slug: string }>();
    if (orgIds.length === 0) return { names, profiles: new Map() };
    const ids = new Set(orgIds);
    const [directory, profiles] = await Promise.all([
      this.orgs.listAcDirectory(),
      this.submissions.getLiveAcProfiles(orgIds),
    ]);
    for (const o of directory) {
      if (ids.has(o.id)) names.set(o.id, { name: o.name, slug: o.slug });
    }
    const profileMap = new Map<
      string,
      { logoUrl: string | null; shortDescription: string | null }
    >();
    for (const [orgId, payload] of profiles) {
      profileMap.set(orgId, {
        logoUrl: payload.logoUrl ?? null,
        shortDescription: payload.shortDescription ?? null,
      });
    }
    return { names, profiles: profileMap };
  }

  /** Build the public DTO for a place row, dropping AC rows whose org isn't a
   *  live A&C (archived / non-A&C). Returns null when the row should be hidden. */
  private toPublicDto(
    row: Place,
    categories: PlaceCategoryRefDto[],
    ac: AcContext,
  ): PlaceDto | null {
    if (row.source === "AC") {
      if (!row.orgId) return null;
      const org = ac.names.get(row.orgId);
      if (!org) return null; // org archived or no longer an A&C
      const profile = ac.profiles.get(row.orgId);
      return {
        id: row.id,
        source: "AC",
        orgId: row.orgId,
        name: org.name,
        description: profile?.shortDescription ?? null,
        imageUrl: profile?.logoUrl ?? null,
        buildingCode: row.buildingCode,
        lat: row.lat,
        lng: row.lng,
        categories,
      };
    }
    return {
      id: row.id,
      source: "BDI",
      orgId: null,
      name: row.name ?? "",
      description: row.description,
      imageUrl: row.imageUrl,
      buildingCode: row.buildingCode,
      lat: row.lat,
      lng: row.lng,
      categories,
    };
  }

  // ── public read (mobile) ──────────────────────────────────────────────────

  /** The campus-map feed: every visible (active, not hidden) marker. */
  async listPublic(): Promise<PlaceDto[]> {
    const rows = await this.db
      .select()
      .from(places)
      .where(and(isNull(places.deletedAt), eq(places.isHidden, false)));
    const categories = await this.getCategoriesForPlaces(rows.map((r) => r.id));
    const acOrgIds = rows.filter((r) => r.source === "AC" && r.orgId).map((r) => r.orgId as string);
    const ac = await this.resolveAcContext(acOrgIds);
    const out: PlaceDto[] = [];
    for (const row of rows) {
      const dto = this.toPublicDto(row, categories.get(row.id) ?? [], ac);
      if (dto) out.push(dto);
    }
    return out;
  }

  /** One visible place (for deep links). 404 if missing, hidden, or an orphaned AC pin. */
  async findPublicById(id: string): Promise<PlaceDto> {
    const [row] = await this.db
      .select()
      .from(places)
      .where(and(eq(places.id, id), isNull(places.deletedAt), eq(places.isHidden, false)))
      .limit(1);
    if (!row) throw new NotFoundException("Lieu introuvable");
    const categories = await this.getCategoriesForPlaces([id]);
    const ac = await this.resolveAcContext(row.source === "AC" && row.orgId ? [row.orgId] : []);
    const dto = this.toPublicDto(row, categories.get(id) ?? [], ac);
    if (!dto) throw new NotFoundException("Lieu introuvable");
    return dto;
  }

  // ── BDI admin ───────────────────────────────────────────────────────────

  private async buildAdminDtos(rows: Place[]): Promise<PlaceAdminDto[]> {
    if (rows.length === 0) return [];
    const categories = await this.getCategoriesForPlaces(rows.map((r) => r.id));
    const acOrgIds = rows.filter((r) => r.source === "AC" && r.orgId).map((r) => r.orgId as string);
    const ac = await this.resolveAcContext(acOrgIds);
    return rows.map((row) => {
      const cats = categories.get(row.id) ?? [];
      if (row.source === "AC" && row.orgId) {
        const org = ac.names.get(row.orgId);
        const profile = ac.profiles.get(row.orgId);
        return {
          id: row.id,
          source: "AC",
          orgId: row.orgId,
          orgName: org?.name ?? null,
          name: org?.name ?? "(A&C archivée)",
          description: profile?.shortDescription ?? null,
          imageUrl: profile?.logoUrl ?? null,
          buildingCode: row.buildingCode,
          lat: row.lat,
          lng: row.lng,
          isHidden: row.isHidden,
          slug: row.slug,
          categories: cats,
        };
      }
      return {
        id: row.id,
        source: "BDI",
        orgId: null,
        orgName: null,
        name: row.name ?? "",
        description: row.description,
        imageUrl: row.imageUrl,
        buildingCode: row.buildingCode,
        lat: row.lat,
        lng: row.lng,
        isHidden: row.isHidden,
        slug: row.slug,
        categories: cats,
      };
    });
  }

  private async findRaw(id: string): Promise<Place> {
    const [row] = await this.db
      .select()
      .from(places)
      .where(and(eq(places.id, id), isNull(places.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Lieu introuvable");
    return row;
  }

  private async findAdminById(id: string): Promise<PlaceAdminDto> {
    const [dto] = await this.buildAdminDtos([await this.findRaw(id)]);
    return dto;
  }

  /** All places for the BDI admin table (includes hidden by default). */
  async listAdmin(query: PlaceListQueryDto): Promise<PlaceAdminDto[]> {
    const conditions: SQL[] = [isNull(places.deletedAt)];
    if (query.source === PlaceSourceFilter.BDI) conditions.push(eq(places.source, "BDI"));
    else if (query.source === PlaceSourceFilter.AC) conditions.push(eq(places.source, "AC"));
    if (query.includeHidden === false) conditions.push(eq(places.isHidden, false));
    if (query.categoryId) {
      const linked = await this.db
        .select({ placeId: placeCategoryLinks.placeId })
        .from(placeCategoryLinks)
        .where(
          and(
            eq(placeCategoryLinks.categoryId, query.categoryId),
            isNull(placeCategoryLinks.deletedAt),
          ),
        );
      const ids = linked.map((l) => l.placeId);
      if (ids.length === 0) return [];
      conditions.push(inArray(places.id, ids));
    }
    const rows = await this.db
      .select()
      .from(places)
      .where(and(...conditions))
      .orderBy(asc(places.name));
    return this.buildAdminDtos(rows);
  }

  async createPlace(dto: CreatePlaceDto, userSub: string): Promise<PlaceAdminDto> {
    const slug = (dto.slug ?? slugify(dto.name)) || null;
    let created: Place;
    try {
      [created] = await this.db
        .insert(places)
        .values({
          source: "BDI",
          name: dto.name,
          slug,
          description: dto.description ?? null,
          imageUrl: dto.imageUrl ?? null,
          buildingCode: dto.buildingCode ?? null,
          lat: dto.lat,
          lng: dto.lng,
          createdBy: userSub,
        })
        .returning();
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException("Un lieu avec ce slug existe déjà.");
      }
      throw err;
    }
    if (dto.categoryIds?.length) {
      await this.setCategories(created.id, dto.categoryIds);
    }
    return this.findAdminById(created.id);
  }

  async updatePlace(id: string, dto: UpdatePlaceDto): Promise<PlaceAdminDto> {
    const existing = await this.findRaw(id);
    if (existing.source === "AC") {
      throw new BadRequestException(
        "Le lieu d'une A&C se modifie depuis son espace ; ici, vous pouvez le masquer ou le supprimer.",
      );
    }
    await this.db
      .update(places)
      .set({
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.description !== undefined && { description: dto.description || null }),
        ...(dto.imageUrl !== undefined && { imageUrl: dto.imageUrl || null }),
        ...(dto.buildingCode !== undefined && { buildingCode: dto.buildingCode || null }),
        ...(dto.lat !== undefined && { lat: dto.lat }),
        ...(dto.lng !== undefined && { lng: dto.lng }),
        updatedAt: new Date(),
      })
      .where(and(eq(places.id, id), isNull(places.deletedAt)));
    return this.findAdminById(id);
  }

  /** Replace a place's full category set (soft-delete dropped, upsert/restore kept). */
  async setCategories(placeId: string, categoryIds: string[]): Promise<PlaceCategoryRefDto[]> {
    const unique = [...new Set(categoryIds)];
    if (unique.length > MAX_PLACE_CATEGORIES) {
      throw new BadRequestException(
        `Un lieu peut avoir au maximum ${MAX_PLACE_CATEGORIES} catégories.`,
      );
    }
    await this.findRaw(placeId);
    if (unique.length > 0) {
      const found = await this.db
        .select({ id: placeCategories.id })
        .from(placeCategories)
        .where(and(inArray(placeCategories.id, unique), isNull(placeCategories.deletedAt)));
      if (found.length !== unique.length) {
        throw new BadRequestException("Une ou plusieurs catégories sont inconnues ou archivées.");
      }
    }
    const now = new Date();
    await this.db.transaction(async (tx) => {
      await tx
        .update(placeCategoryLinks)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(placeCategoryLinks.placeId, placeId),
            isNull(placeCategoryLinks.deletedAt),
            unique.length ? notInArray(placeCategoryLinks.categoryId, unique) : undefined,
          ),
        );
      if (unique.length) {
        await tx
          .insert(placeCategoryLinks)
          .values(unique.map((categoryId) => ({ placeId, categoryId })))
          .onConflictDoUpdate({
            target: [placeCategoryLinks.placeId, placeCategoryLinks.categoryId],
            set: { deletedAt: null, updatedAt: now },
          });
      }
    });
    return (await this.getCategoriesForPlaces([placeId])).get(placeId) ?? [];
  }

  async setHidden(id: string, hidden: boolean): Promise<PlaceAdminDto> {
    await this.findRaw(id);
    await this.db
      .update(places)
      .set({ isHidden: hidden, updatedAt: new Date() })
      .where(and(eq(places.id, id), isNull(places.deletedAt)));
    return this.findAdminById(id);
  }

  async archive(id: string): Promise<void> {
    await this.findRaw(id);
    await this.db
      .update(places)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(places.id, id));
  }

  async restore(id: string): Promise<PlaceAdminDto> {
    const [row] = await this.db
      .update(places)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(eq(places.id, id))
      .returning();
    if (!row) throw new NotFoundException("Lieu introuvable");
    return this.findAdminById(id);
  }

  /** Validate + store a marker photo (BDI places). Returns its relative public URL. */
  async uploadPlaceImage(file: Express.Multer.File): Promise<{ url: string }> {
    if (!file) throw new BadRequestException("Aucun fichier reçu.");
    if (!ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
      throw new BadRequestException("Format non supporté (PNG, JPEG, WEBP ou GIF).");
    }
    const stored = await this.files.saveFile("places", file, "image");
    return { url: `/api/carte/place-images/${stored.filename}` };
  }

  // ── A&C self-location (immediate, unmoderated) ────────────────────────────

  /**
   * Every active A&C org with its current map pin (or null) — powers the BDI
   * "place an A&C" picker in the dashboard. Name/identity come from the org;
   * the pin is the `source = 'AC'` place row.
   */
  async listAcOrgs(): Promise<AcOrgPlaceDto[]> {
    const directory = await this.orgs.listAcDirectory();
    const pinRows = await this.db
      .select({
        id: places.id,
        orgId: places.orgId,
        lat: places.lat,
        lng: places.lng,
        buildingCode: places.buildingCode,
        isHidden: places.isHidden,
      })
      .from(places)
      .where(and(eq(places.source, "AC"), isNull(places.deletedAt)));
    const byOrg = new Map(pinRows.filter((r) => r.orgId).map((r) => [r.orgId as string, r]));
    return directory.map((o) => {
      const p = byOrg.get(o.id);
      return {
        orgId: o.id,
        name: o.name,
        slug: o.slug,
        type: o.type,
        pin: p
          ? {
              id: p.id,
              lat: p.lat,
              lng: p.lng,
              buildingCode: p.buildingCode,
              isHidden: p.isHidden,
            }
          : null,
      };
    });
  }

  /** The A&C's current pin (or null), for the dashboard location card. */
  async getMyAcPlace(
    orgId: string,
  ): Promise<{ lat: number; lng: number; buildingCode: string | null } | null> {
    const [row] = await this.db
      .select({
        lat: places.lat,
        lng: places.lng,
        buildingCode: places.buildingCode,
      })
      .from(places)
      .where(and(eq(places.orgId, orgId), eq(places.source, "AC"), isNull(places.deletedAt)))
      .limit(1);
    return row ?? null;
  }

  /** Create or move the A&C's single pin. Immediate — no moderation. */
  async upsertMyAcPlace(
    orgId: string,
    dto: UpsertMyPlaceDto,
  ): Promise<{ lat: number; lng: number; buildingCode: string | null }> {
    await this.orgs.findById(orgId); // 404 if the org doesn't exist
    const [existing] = await this.db
      .select({ id: places.id })
      .from(places)
      .where(and(eq(places.orgId, orgId), eq(places.source, "AC"), isNull(places.deletedAt)))
      .limit(1);
    const now = new Date();
    if (existing) {
      await this.db
        .update(places)
        .set({
          lat: dto.lat,
          lng: dto.lng,
          buildingCode: dto.buildingCode ?? null,
          updatedAt: now,
        })
        .where(eq(places.id, existing.id));
    } else {
      await this.db.insert(places).values({
        source: "AC",
        orgId,
        lat: dto.lat,
        lng: dto.lng,
        buildingCode: dto.buildingCode ?? null,
      });
    }
    return { lat: dto.lat, lng: dto.lng, buildingCode: dto.buildingCode ?? null };
  }
}
