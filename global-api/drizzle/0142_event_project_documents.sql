CREATE TABLE "event_project_document_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"filename" text NOT NULL,
	"mime_type" text NOT NULL,
	"file_path" text NOT NULL,
	"file_size" integer NOT NULL,
	"note" text,
	"uploaded_by" text NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_project_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"category" text,
	"description" text,
	"restricted" boolean DEFAULT false NOT NULL,
	"created_by" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "event_project_document_versions" ADD CONSTRAINT "event_project_document_versions_document_id_event_project_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."event_project_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_project_documents" ADD CONSTRAINT "event_project_documents_project_id_event_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."event_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "event_project_document_versions_document_version_uniq" ON "event_project_document_versions" USING btree ("document_id","version");--> statement-breakpoint
CREATE INDEX "event_project_documents_project_idx" ON "event_project_documents" USING btree ("project_id","deleted_at");