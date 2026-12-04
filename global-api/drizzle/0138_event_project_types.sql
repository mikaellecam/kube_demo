CREATE TABLE "event_project_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"name" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "event_projects" ADD COLUMN "type_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "event_project_types_name_uniq" ON "event_project_types" USING btree (lower("name")) WHERE "deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "event_projects" ADD CONSTRAINT "event_projects_type_id_event_project_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."event_project_types"("id") ON DELETE restrict ON UPDATE no action;