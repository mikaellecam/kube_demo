CREATE TABLE "inventory_item_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"item_id" uuid NOT NULL,
	"label" text,
	"quantity" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "inventory_item_variants_quantity_check" CHECK ("quantity" >= 0)
);
--> statement-breakpoint
ALTER TABLE "inventory_reservation_lines" ADD COLUMN "variant_id" uuid;--> statement-breakpoint
ALTER TABLE "inventory_item_variants" ADD CONSTRAINT "inventory_item_variants_item_id_inventory_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inventory_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_item_variants_label_uniq" ON "inventory_item_variants" USING btree ("item_id",lower(coalesce("label", ''))) WHERE "deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "inventory_reservation_lines" ADD CONSTRAINT "inventory_reservation_lines_variant_id_inventory_item_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."inventory_item_variants"("id") ON DELETE restrict ON UPDATE no action;