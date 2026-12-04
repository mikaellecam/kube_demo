CREATE TABLE "event_project_blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"location" text,
	"lead_student_id" uuid,
	"notes" text,
	"created_by" text NOT NULL,
	CONSTRAINT "event_project_blocks_range_check" CHECK ("ends_at" > "starts_at")
);
--> statement-breakpoint
ALTER TABLE "event_project_blocks" ADD CONSTRAINT "event_project_blocks_project_id_event_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."event_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_project_blocks" ADD CONSTRAINT "event_project_blocks_lead_student_id_students_id_fk" FOREIGN KEY ("lead_student_id") REFERENCES "public"."students"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_project_blocks_project_idx" ON "event_project_blocks" USING btree ("project_id","starts_at");