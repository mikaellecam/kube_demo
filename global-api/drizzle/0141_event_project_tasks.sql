CREATE TYPE "public"."event_task_priority" AS ENUM('NONE', 'LOW', 'MEDIUM', 'HIGH', 'URGENT');--> statement-breakpoint
CREATE TYPE "public"."event_task_status" AS ENUM('TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE');--> statement-breakpoint
CREATE TABLE "event_project_task_assignees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"task_id" uuid NOT NULL,
	"student_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_project_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"status" "event_task_status" DEFAULT 'TODO' NOT NULL,
	"priority" "event_task_priority" DEFAULT 'NONE' NOT NULL,
	"due_offset_days" integer,
	"is_milestone" boolean DEFAULT false NOT NULL,
	"labels" text[] DEFAULT '{}'::text[] NOT NULL,
	"checklist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"position" double precision DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "event_project_task_assignees" ADD CONSTRAINT "event_project_task_assignees_task_id_event_project_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."event_project_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_project_task_assignees" ADD CONSTRAINT "event_project_task_assignees_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_project_tasks" ADD CONSTRAINT "event_project_tasks_project_id_event_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."event_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "event_project_task_assignees_live_uniq" ON "event_project_task_assignees" USING btree ("task_id","student_id") WHERE "deleted_at" is null;--> statement-breakpoint
CREATE INDEX "event_project_task_assignees_student_idx" ON "event_project_task_assignees" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "event_project_tasks_board_idx" ON "event_project_tasks" USING btree ("project_id","status","position");