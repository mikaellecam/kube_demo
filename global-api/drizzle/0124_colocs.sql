CREATE TYPE "public"."coloc_revision_status" AS ENUM('PENDING', 'APPROVED', 'REJECTED');--> statement-breakpoint
CREATE TABLE "coloc_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"coloc_id" uuid,
	"student_id" uuid NOT NULL,
	"status" "coloc_revision_status" DEFAULT 'PENDING' NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"logo_url" text,
	"instagram" text,
	"address_label" text NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"rejection_reason" text
);
--> statement-breakpoint
CREATE TABLE "colocs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"owner_student_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"logo_url" text,
	"instagram" text,
	"address_label" text NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"show_on_map" boolean DEFAULT false NOT NULL,
	"is_hidden" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "coloc_revisions" ADD CONSTRAINT "coloc_revisions_coloc_id_colocs_id_fk" FOREIGN KEY ("coloc_id") REFERENCES "public"."colocs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coloc_revisions" ADD CONSTRAINT "coloc_revisions_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "colocs" ADD CONSTRAINT "colocs_owner_student_id_students_id_fk" FOREIGN KEY ("owner_student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "coloc_revisions_one_pending_uniq" ON "coloc_revisions" USING btree ("student_id") WHERE "status" = 'PENDING' AND "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "coloc_revisions_status_idx" ON "coloc_revisions" USING btree ("status");--> statement-breakpoint
CREATE INDEX "coloc_revisions_coloc_idx" ON "coloc_revisions" USING btree ("coloc_id");--> statement-breakpoint
CREATE UNIQUE INDEX "colocs_one_per_owner_uniq" ON "colocs" USING btree ("owner_student_id") WHERE "deleted_at" IS NULL;