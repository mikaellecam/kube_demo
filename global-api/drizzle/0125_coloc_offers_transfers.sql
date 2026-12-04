CREATE TYPE "public"."coloc_offer_kind" AS ENUM('FULL_ROTATION', 'ROOM_TO_FILL');--> statement-breakpoint
CREATE TYPE "public"."coloc_transfer_status" AS ENUM('PENDING', 'ACCEPTED', 'REFUSED', 'CANCELLED');--> statement-breakpoint
CREATE TABLE "coloc_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"coloc_id" uuid NOT NULL,
	"places" integer NOT NULL,
	"available_from" date NOT NULL,
	"kind" "coloc_offer_kind" NOT NULL,
	"created_by" text,
	"closed_at" timestamp with time zone,
	"closed_by" text
);
--> statement-breakpoint
CREATE TABLE "coloc_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"coloc_id" uuid NOT NULL,
	"from_student_id" uuid NOT NULL,
	"to_student_id" uuid NOT NULL,
	"recipient_email" text NOT NULL,
	"status" "coloc_transfer_status" DEFAULT 'PENDING' NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "coloc_offers" ADD CONSTRAINT "coloc_offers_coloc_id_colocs_id_fk" FOREIGN KEY ("coloc_id") REFERENCES "public"."colocs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coloc_transfers" ADD CONSTRAINT "coloc_transfers_coloc_id_colocs_id_fk" FOREIGN KEY ("coloc_id") REFERENCES "public"."colocs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coloc_transfers" ADD CONSTRAINT "coloc_transfers_from_student_id_students_id_fk" FOREIGN KEY ("from_student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coloc_transfers" ADD CONSTRAINT "coloc_transfers_to_student_id_students_id_fk" FOREIGN KEY ("to_student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "coloc_offers_one_open_uniq" ON "coloc_offers" USING btree ("coloc_id") WHERE "closed_at" IS NULL AND "deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "coloc_transfers_one_pending_uniq" ON "coloc_transfers" USING btree ("coloc_id") WHERE "status" = 'PENDING' AND "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "coloc_transfers_to_idx" ON "coloc_transfers" USING btree ("to_student_id");