DROP INDEX "inventory_categories_name_uniq";--> statement-breakpoint
ALTER TABLE "ac_access" ADD COLUMN "inventory_level" "grant_level";--> statement-breakpoint
ALTER TABLE "inventory_categories" ADD COLUMN "org_id" uuid;--> statement-breakpoint
ALTER TABLE "inventory_items" ADD COLUMN "org_id" uuid;--> statement-breakpoint
ALTER TABLE "storage_locations" ADD COLUMN "org_id" uuid;--> statement-breakpoint
ALTER TABLE "inventory_categories" ADD CONSTRAINT "inventory_categories_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_locations" ADD CONSTRAINT "storage_locations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_categories_name_uniq" ON "inventory_categories" USING btree (coalesce("org_id", '00000000-0000-0000-0000-000000000000'::uuid),lower("name")) WHERE "deleted_at" IS NULL;