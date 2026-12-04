CREATE TYPE "public"."event_project_status" AS ENUM('IDEA', 'PREPARATION', 'READY', 'DONE', 'CLOSED');--> statement-breakpoint
CREATE TYPE "public"."event_project_type" AS ENUM('SOIREE', 'GALA', 'WEI', 'CONFERENCE', 'SPORT', 'VOYAGE', 'AUTRE');--> statement-breakpoint
CREATE TABLE "event_project_responsables" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"project_id" uuid NOT NULL,
	"student_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"title" text NOT NULL,
	"description" text,
	"location" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"type" "event_project_type" NOT NULL,
	"status" "event_project_status" DEFAULT 'IDEA' NOT NULL,
	"created_by" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "event_project_responsables" ADD CONSTRAINT "event_project_responsables_project_id_event_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."event_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_project_responsables" ADD CONSTRAINT "event_project_responsables_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "event_project_responsables_live_uniq" ON "event_project_responsables" USING btree ("project_id","student_id") WHERE "deleted_at" is null;--> statement-breakpoint
CREATE INDEX "event_project_responsables_student_idx" ON "event_project_responsables" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "event_projects_starts_at_idx" ON "event_projects" USING btree ("starts_at");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_project_id_event_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."event_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "events_project_idx" ON "events" USING btree ("project_id");