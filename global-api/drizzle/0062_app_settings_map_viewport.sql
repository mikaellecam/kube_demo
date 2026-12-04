-- Campus-map viewport on the app_settings singleton (modules/settings).
--
-- Moves the camera (center / zoom / min / max / pan bounds) out of hardcoded
-- constants in the mobile app and dashboard so the BDE can widen or recentre the
-- map from the dashboard without an app release.
--
-- Deliberately left NULL: the clients treat the viewport as configured only when
-- EVERY map_* column is non-null, and otherwise fall back to their built-in
-- constants (mobile features/carte/map-style.ts, dashboard shared/map/campus.ts).
-- Seeding nothing here means behaviour is unchanged until the BDE saves a view,
-- and — because the mobile app has no query persistence — a cold offline start
-- still gets a correct camera from the constants.
--
-- The pan bounds must stay inside the basemap pmtiles extent or users pan into
-- blank grey tiles; that invariant is enforced in AppSettingsService against the
-- live archive header (CampusTilesService.getExtent), not here.

ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "map_center_lng" double precision;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "map_center_lat" double precision;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "map_zoom" double precision;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "map_min_zoom" double precision;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "map_max_zoom" double precision;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "map_bounds_west" double precision;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "map_bounds_south" double precision;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "map_bounds_east" double precision;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "map_bounds_north" double precision;
