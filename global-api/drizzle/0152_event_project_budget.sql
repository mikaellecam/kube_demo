CREATE TYPE "public"."event_budget_direction" AS ENUM('INCOME', 'EXPENSE');--> statement-breakpoint
CREATE TABLE "event_project_budget_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"project_id" uuid NOT NULL,
	"label" text NOT NULL,
	"category" text,
	"direction" "event_budget_direction" NOT NULL,
	"amount" numeric(10, 2) NOT NULL,
	"notes" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	CONSTRAINT "event_project_budget_lines_amount_check" CHECK ("amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "event_project_budget_lines" ADD CONSTRAINT "event_project_budget_lines_project_id_event_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."event_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_project_budget_lines_project_idx" ON "event_project_budget_lines" USING btree ("project_id","deleted_at");