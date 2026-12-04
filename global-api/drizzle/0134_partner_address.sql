ALTER TABLE "partners" ADD COLUMN "address_label" text;--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "lat" double precision;--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "lng" double precision;--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_address_whole_chk" CHECK (("address_label" IS NULL) = ("lat" IS NULL) AND ("lat" IS NULL) = ("lng" IS NULL));