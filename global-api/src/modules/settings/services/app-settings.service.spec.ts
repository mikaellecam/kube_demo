import { describe, expect, it } from "vitest";
import { BadRequestException } from "@nestjs/common";
import { AppSettingsService } from "./app-settings.service";
import type { MapViewportInputDto } from "../dto/app-settings.dto";
import type { CampusTilesService } from "@modules/carte/services/campus-tiles.service";
import type { Database } from "@common/database/database.module";

/**
 * Viewport validation only. These rules all reject BEFORE the service touches
 * the database, so the tests need no Drizzle double — hence a deliberately inert
 * `db`: if a case ever reaches it, that itself is the bug.
 */
const db = new Proxy(
  {},
  {
    get() {
      throw new Error("database must not be touched when the viewport is invalid");
    },
  },
) as Database;

const tilesWithExtent = (extent: [number, number, number, number] | null) =>
  ({ getExtent: () => Promise.resolve(extent) }) as unknown as CampusTilesService;

/** The campus values currently hardcoded in the clients. */
const VALID: MapViewportInputDto = {
  center: [3.51302, 50.32328],
  zoom: 16,
  minZoom: 15.5,
  maxZoom: 18,
  bounds: [3.50773, 50.31747, 3.51831, 50.3291],
};
const CAMPUS_EXTENT: [number, number, number, number] = [3.50773, 50.31747, 3.51831, 50.3291];

const update = (map: MapViewportInputDto, extent = CAMPUS_EXTENT as typeof CAMPUS_EXTENT | null) =>
  new AppSettingsService(db, tilesWithExtent(extent)).update({ map }, "user-sub");

describe("AppSettingsService — map viewport validation", () => {
  it("rejects bounds that reach outside the basemap extent", async () => {
    // The invariant that matters: widening past the tiles strands users in grey.
    const tooWide = {
      ...VALID,
      bounds: [3.4, 50.2, 3.7, 50.5] as [number, number, number, number],
    };
    await expect(update(tooWide)).rejects.toThrow(BadRequestException);
  });

  it("accepts bounds exactly equal to the extent (tolerates rounding)", async () => {
    // Equal bounds must not be rejected — "Utiliser la vue actuelle" on a map
    // fitted to the extent produces exactly this.
    await expect(update(VALID)).rejects.toThrow(
      // Passes validation, then hits the inert db proxy — proving it got past
      // every geometric check.
      /database must not be touched/,
    );
  });

  it("skips the extent check when no basemap is mounted", async () => {
    const wide = { ...VALID, bounds: [3.0, 50.0, 4.0, 51.0] as [number, number, number, number] };
    await expect(update(wide, null)).rejects.toThrow(/database must not be touched/);
  });

  it("rejects unordered bounds", async () => {
    const flipped = {
      ...VALID,
      bounds: [3.51831, 50.3291, 3.50773, 50.31747] as [number, number, number, number],
    };
    await expect(update(flipped)).rejects.toThrow(BadRequestException);
  });

  it("rejects a centre outside its own bounds", async () => {
    await expect(update({ ...VALID, center: [3.4, 50.32328] })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("rejects minZoom greater than maxZoom", async () => {
    await expect(update({ ...VALID, minZoom: 19, maxZoom: 18, zoom: 18 })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("rejects an initial zoom outside the min/max window", async () => {
    await expect(update({ ...VALID, zoom: 21 })).rejects.toThrow(BadRequestException);
  });

  it("rejects coordinates off the globe", async () => {
    await expect(
      update({ ...VALID, center: [200, 50.32328], bounds: [199, 50, 201, 51] }),
    ).rejects.toThrow(BadRequestException);
  });
});

/**
 * The mobile gate fails OPEN on anything it cannot parse as `x.y.z`, so a value
 * this service accepts but the client can't read is a gate that looks armed and
 * lets every outdated install through. Rejection happens before the db, so the
 * inert double above still stands in.
 */
describe.each(["minRuntimeVersion", "minAppVersion"] as const)(
  "AppSettingsService — %s gate",
  (field) => {
    const save = (value: string) =>
      new AppSettingsService(db, tilesWithExtent(null)).update({ [field]: value }, "user-sub");

    it.each(["1", "1.0", "v1.0.0", "1.0.0-beta", "1.0.0.0", "latest"])(
      "rejects %s",
      async (value) => {
        await expect(save(value)).rejects.toThrow(BadRequestException);
      },
    );

    it("accepts a well-formed x.y.z", async () => {
      // Reaches the db double, which throws its own error — proof it got past
      // validation rather than being rejected.
      await expect(save("10.2.30")).rejects.toThrow("database must not be touched");
    });

    it("accepts empty, which clears the gate", async () => {
      await expect(save("  ")).rejects.toThrow("database must not be touched");
    });
  },
);
