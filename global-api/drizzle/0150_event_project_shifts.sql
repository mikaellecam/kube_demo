CREATE TABLE "event_project_shift_assignees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"shift_id" uuid NOT NULL,
	"student_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_project_shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"project_id" uuid NOT NULL,
	"role" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"needed" integer DEFAULT 1 NOT NULL,
	"location" text,
	"notes" text,
	"created_by" text NOT NULL,
	CONSTRAINT "event_project_shifts_range_check" CHECK ("ends_at" > "starts_at"),
	CONSTRAINT "event_project_shifts_needed_check" CHECK ("needed" >= 1)
);
--> statement-breakpoint
ALTER TABLE "event_project_shift_assignees" ADD CONSTRAINT "event_project_shift_assignees_shift_id_event_project_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."event_project_shifts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_project_shift_assignees" ADD CONSTRAINT "event_project_shift_assignees_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_project_shifts" ADD CONSTRAINT "event_project_shifts_project_id_event_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."event_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "event_project_shift_assignees_live_uniq" ON "event_project_shift_assignees" USING btree ("shift_id","student_id") WHERE "deleted_at" is null;--> statement-breakpoint
CREATE INDEX "event_project_shift_assignees_student_idx" ON "event_project_shift_assignees" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "event_project_shifts_project_idx" ON "event_project_shifts" USING btree ("project_id","starts_at");