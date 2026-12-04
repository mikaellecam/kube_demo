-- 0112 — Place categories carry their own map badge (icon + colour) and whether
-- they show at every zoom, edited by BDI from the dashboard map instead of being
-- hard-coded per slug in the mobile app. Backfills the four campus categories
-- with the look the app shipped with.

ALTER TABLE "place_categories" ADD COLUMN "icon" text DEFAULT 'location-dot' NOT NULL;
--> statement-breakpoint
ALTER TABLE "place_categories" ADD COLUMN "color" text DEFAULT '#5F6368' NOT NULL;
--> statement-breakpoint
ALTER TABLE "place_categories" ADD COLUMN "featured" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
UPDATE "place_categories" SET "icon" = 'utensils', "color" = '#F08A24' WHERE "slug" = 'restauration';
--> statement-breakpoint
UPDATE "place_categories" SET "icon" = 'futbol', "color" = '#2E9E5B', "featured" = false WHERE "slug" = 'sports';
--> statement-breakpoint
UPDATE "place_categories" SET "icon" = 'circle-info', "color" = '#1565C0' WHERE "slug" = 'services';
--> statement-breakpoint
UPDATE "place_categories" SET "icon" = 'star', "color" = '#CD0101' WHERE "slug" = 'lieux-cultes';
