CREATE TABLE "event_characteristics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_checklist_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"title" text NOT NULL,
	"instructions" text,
	"due_offset_days" integer,
	"required_characteristic_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"requires_document" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "event_project_types" ADD COLUMN "default_characteristic_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "event_projects" ADD COLUMN "characteristic_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "event_project_tasks" ADD COLUMN "checklist_item_id" uuid;--> statement-breakpoint
ALTER TABLE "event_project_tasks" ADD COLUMN "document_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "event_characteristics_name_uniq" ON "event_characteristics" USING btree (lower("name")) WHERE "deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "event_project_tasks" ADD CONSTRAINT "event_project_tasks_checklist_item_id_event_checklist_items_id_fk" FOREIGN KEY ("checklist_item_id") REFERENCES "public"."event_checklist_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_project_tasks" ADD CONSTRAINT "event_project_tasks_document_id_event_project_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."event_project_documents"("id") ON DELETE set null ON UPDATE no action;