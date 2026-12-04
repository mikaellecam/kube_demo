import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { CampusTilesService } from "@modules/carte/services/campus-tiles.service";
import { NO_CHARTER_LIMITS, type CharterLimits } from "@common/auth/charter-access";
import { appSettings, type AppSettings } from "../entities/app-settings.schema";
import {
  type AppSettingsDto,
  type MapViewportDto,
  type NdfSettingsDto,
  type MapViewportInputDto,
  type UpdateAppSettingsDto,
  type UpdateCharterLimitsDto,
} from "../dto/app-settings.dto";

/** Columns cleared together when the viewport is unset. */
const MAP_COLUMNS_NULL = {
  mapCenterLng: null,
  mapCenterLat: null,
  mapZoom: null,
  mapMinZoom: null,
  mapMaxZoom: null,
  mapBoundsWest: null,
  mapBoundsSouth: null,
  mapBoundsEast: null,
  mapBoundsNorth: null,
} as const;

/** The only shape the mobile gate can compare numerically. */
const RUNTIME_VERSION = /^\d+\.\d+\.\d+$/;

/**
 * Owns the singleton `app_settings` row. `get()` returns it (or sensible defaults
 * if none authored yet); `update()` upserts it. Persistence + viewport validation;
 * auth is enforced by the controllers.
 */
@Injectable()
export class AppSettingsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly tiles: CampusTilesService,
  ) {}

  /** All-or-nothing: a partially-filled viewport is treated as unconfigured. */
  private toMapDto(row: AppSettings | undefined): MapViewportDto | null {
    if (!row) return null;
    const {
      mapCenterLng,
      mapCenterLat,
      mapZoom,
      mapMinZoom,
      mapMaxZoom,
      mapBoundsWest,
      mapBoundsSouth,
      mapBoundsEast,
      mapBoundsNorth,
    } = row;
    const values = [
      mapCenterLng,
      mapCenterLat,
      mapZoom,
      mapMinZoom,
      mapMaxZoom,
      mapBoundsWest,
      mapBoundsSouth,
      mapBoundsEast,
      mapBoundsNorth,
    ];
    if (values.some((v) => v === null || v === undefined)) return null;
    return {
      center: [mapCenterLng!, mapCenterLat!],
      zoom: mapZoom!,
      minZoom: mapMinZoom!,
      maxZoom: mapMaxZoom!,
      bounds: [mapBoundsWest!, mapBoundsSouth!, mapBoundsEast!, mapBoundsNorth!],
    };
  }

  /**
   * Treasury-owned slice of the settings singleton: the cotisation prices.
   *
   * Lives here because `app_settings` is owned by this module, but it is
   * exposed through the treasury controller so it sits behind the `treasury`
   * grant rather than the BDI-only settings screen.
   *
   * It used to carry "which caisse receives cash cotisations" as well. That
   * setting is gone: every ESPECES ledger line now owns a caisse movement, the
   * register is resolved per set of books, and a setting that could be left
   * empty would only be a way to stop the books balancing.
   */
  async getCotisationSettings(): Promise<{ priceFull: string; priceDemi: string }> {
    const [row] = await this.db
      .select({
        priceFull: appSettings.cotisationPriceFull,
        priceDemi: appSettings.cotisationPriceDemi,
      })
      .from(appSettings)
      .limit(1);
    return {
      priceFull: row?.priceFull ?? "20.00",
      priceDemi: row?.priceDemi ?? "10.00",
    };
  }

  async updateCotisationSettings(
    dto: { priceFull?: string; priceDemi?: string },
    userSub: string,
  ): Promise<{ priceFull: string; priceDemi: string }> {
    await this.upsert(
      {
        ...(dto.priceFull !== undefined && { cotisationPriceFull: dto.priceFull }),
        ...(dto.priceDemi !== undefined && { cotisationPriceDemi: dto.priceDemi }),
      },
      userSub,
    );
    return this.getCotisationSettings();
  }

  /**
   * NDF slice of the settings singleton: the submission kill-switch and the
   * notice shown in its place. Exposed through the expense-reports controller
   * (behind the `treasury` grant) for the same reason the cotisation slice is.
   *
   * `blocked` is deliberately independent of `message`/`url`, so re-opening
   * submission and closing it again keeps the notice the treasurer wrote.
   */
  async getNdfSettings(): Promise<NdfSettingsDto> {
    const [row] = await this.db
      .select({
        blocked: appSettings.ndfSubmissionsBlocked,
        message: appSettings.ndfBlockedMessage,
        url: appSettings.ndfBlockedUrl,
      })
      .from(appSettings)
      .limit(1);
    return {
      blocked: row?.blocked ?? false,
      message: row?.message ?? null,
      url: row?.url ?? null,
    };
  }

  async updateNdfSettings(
    dto: { blocked: boolean; message?: string | null; url?: string | null },
    userSub: string,
  ): Promise<NdfSettingsDto> {
    await this.upsert(
      {
        ndfSubmissionsBlocked: dto.blocked,
        ...(dto.message !== undefined && { ndfBlockedMessage: dto.message?.trim() || null }),
        ...(dto.url !== undefined && { ndfBlockedUrl: dto.url?.trim() || null }),
      },
      userSub,
    );
    return this.getNdfSettings();
  }

  /**
   * Charter slice of the settings singleton: the three clocks, each optional and
   * OFF until the BDE sets it. Exposed through the assos-clubs charter
   * controller, behind that grant, like the NDF and cotisation slices are
   * through theirs.
   *
   * Nothing is copied onto a charter row, so lowering a number re-decides every
   * organization on the next read, and clearing one stops that clock everywhere.
   */
  async charterLimits(): Promise<CharterLimits> {
    const [row] = await this.db
      .select({
        validityDays: appSettings.charterValidityDays,
        graceDays: appSettings.charterGraceDays,
        onboardingDays: appSettings.charterOnboardingDays,
      })
      .from(appSettings)
      .limit(1);
    return row ?? NO_CHARTER_LIMITS;
  }

  async updateCharterLimits(dto: UpdateCharterLimitsDto, userSub: string): Promise<CharterLimits> {
    await this.upsert(
      {
        ...(dto.validityDays !== undefined && { charterValidityDays: dto.validityDays }),
        ...(dto.graceDays !== undefined && { charterGraceDays: dto.graceDays }),
        ...(dto.onboardingDays !== undefined && { charterOnboardingDays: dto.onboardingDays }),
      },
      userSub,
    );
    return this.charterLimits();
  }

  /**
   * Write a partial set of columns onto the singleton, creating it if the BDE
   * has never saved anything. Every writer goes through here so the "exactly
   * one row" invariant lives in one place.
   */
  private async upsert(
    values: Partial<typeof appSettings.$inferInsert>,
    userSub: string,
  ): Promise<AppSettings> {
    const stamped = { ...values, updatedBy: userSub, updatedAt: new Date() };
    const [existing] = await this.db.select({ id: appSettings.id }).from(appSettings).limit(1);
    if (existing) {
      const [updated] = await this.db
        .update(appSettings)
        .set(stamped)
        .where(eq(appSettings.id, existing.id))
        .returning();
      return updated;
    }
    const [created] = await this.db.insert(appSettings).values(stamped).returning();
    return created;
  }

  private toDto(row: AppSettings | undefined): AppSettingsDto {
    return {
      bdeWebsiteUrl: row?.bdeWebsiteUrl ?? null,
      minRuntimeVersion: row?.minRuntimeVersion ?? null,
      minAppVersion: row?.minAppVersion ?? null,
      map: this.toMapDto(row),
    };
  }

  /**
   * Validated here rather than with `@Matches` because getting it wrong is
   * silent: the mobile comparison fails OPEN on anything it cannot parse, so a
   * malformed value would leave the gate looking configured while letting every
   * outdated install straight through. Empty clears the gate on purpose.
   */
  private assertValidVersionGate(value: string): void {
    const trimmed = value.trim();
    if (trimmed && !RUNTIME_VERSION.test(trimmed))
      throw new BadRequestException(
        "La version minimale doit être au format x.y.z, par exemple 1.1.0.",
      );
  }

  /**
   * Cross-field rules class-validator can't express, plus the invariant that
   * matters: the pan clamp must stay inside the basemap's real extent, or the
   * BDE can strand users in blank grey tiles. The extent is read from the
   * pmtiles header, so re-clipping a wider basemap widens what's allowed here
   * automatically. When the archive isn't mounted (dev) that check is skipped —
   * the geometric checks below still apply.
   */
  private async assertValidViewport(map: MapViewportInputDto): Promise<void> {
    const [lng, lat] = map.center;
    const [west, south, east, north] = map.bounds;

    if (lat < -90 || lat > 90 || lng < -180 || lng > 180)
      throw new BadRequestException("Le centre de la carte est hors des coordonnées valides.");
    if (south < -90 || north > 90 || west < -180 || east > 180)
      throw new BadRequestException("Les limites de la carte sont hors des coordonnées valides.");
    if (west >= east || south >= north)
      throw new BadRequestException(
        "Les limites doivent être ordonnées [ouest, sud, est, nord] et non vides.",
      );
    if (map.minZoom > map.maxZoom)
      throw new BadRequestException("Le zoom minimum ne peut pas dépasser le zoom maximum.");
    if (map.zoom < map.minZoom || map.zoom > map.maxZoom)
      throw new BadRequestException("Le zoom initial doit être compris entre le min et le max.");
    if (lng < west || lng > east || lat < south || lat > north)
      throw new BadRequestException("Le centre doit se situer à l'intérieur des limites.");

    const extent = await this.tiles.getExtent();
    if (!extent) return;
    const [tw, ts, te, tn] = extent;
    // Small tolerance: the clip bbox and the header can differ by rounding.
    const E = 1e-6;
    if (west < tw - E || south < ts - E || east > te + E || north > tn + E)
      throw new BadRequestException(
        `Les limites dépassent la zone couverte par le fond de carte ` +
          `([${tw.toFixed(5)}, ${ts.toFixed(5)}, ${te.toFixed(5)}, ${tn.toFixed(5)}]). ` +
          `Regénérez le basemap sur une zone plus large avant d'élargir la vue.`,
      );
  }

  async get(): Promise<AppSettingsDto> {
    const [row] = await this.db.select().from(appSettings).limit(1);
    return this.toDto(row);
  }

  async update(dto: UpdateAppSettingsDto, userSub: string): Promise<AppSettingsDto> {
    if (dto.minRuntimeVersion !== undefined) this.assertValidVersionGate(dto.minRuntimeVersion);
    if (dto.minAppVersion !== undefined) this.assertValidVersionGate(dto.minAppVersion);

    let mapValues: Record<string, number | null> = {};
    if (dto.map === null) {
      mapValues = { ...MAP_COLUMNS_NULL };
    } else if (dto.map !== undefined) {
      await this.assertValidViewport(dto.map);
      mapValues = {
        mapCenterLng: dto.map.center[0],
        mapCenterLat: dto.map.center[1],
        mapZoom: dto.map.zoom,
        mapMinZoom: dto.map.minZoom,
        mapMaxZoom: dto.map.maxZoom,
        mapBoundsWest: dto.map.bounds[0],
        mapBoundsSouth: dto.map.bounds[1],
        mapBoundsEast: dto.map.bounds[2],
        mapBoundsNorth: dto.map.bounds[3],
      };
    }

    const row = await this.upsert(
      {
        ...(dto.bdeWebsiteUrl !== undefined && { bdeWebsiteUrl: dto.bdeWebsiteUrl.trim() || null }),
        ...(dto.minRuntimeVersion !== undefined && {
          minRuntimeVersion: dto.minRuntimeVersion.trim() || null,
        }),
        ...(dto.minAppVersion !== undefined && {
          minAppVersion: dto.minAppVersion.trim() || null,
        }),
        ...mapValues,
      },
      userSub,
    );
    return this.toDto(row);
  }
}
