ALTER TABLE "inventory_items" DROP CONSTRAINT "inventory_items_quantity_check";--> statement-breakpoint
ALTER TABLE "inventory_reservation_lines" DROP CONSTRAINT "inventory_reservation_lines_item_id_inventory_items_id_fk";
--> statement-breakpoint
DROP INDEX "inventory_reservation_lines_item_uniq";--> statement-breakpoint
ALTER TABLE "inventory_reservation_lines" ALTER COLUMN "variant_id" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_reservation_lines_variant_uniq" ON "inventory_reservation_lines" USING btree ("reservation_id","variant_id");--> statement-breakpoint
ALTER TABLE "inventory_items" DROP COLUMN "quantity";--> statement-breakpoint
ALTER TABLE "inventory_reservation_lines" DROP COLUMN "item_id";