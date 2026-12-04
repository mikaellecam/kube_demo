CREATE TYPE "public"."event_project_document_kind" AS ENUM('FILE', 'WRITTEN');--> statement-breakpoint
ALTER TABLE "event_project_documents" ADD COLUMN "kind" "event_project_document_kind" DEFAULT 'FILE' NOT NULL;--> statement-breakpoint
ALTER TABLE "event_project_documents" ADD COLUMN "content" jsonb;--> statement-breakpoint
ALTER TABLE "event_project_documents" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "event_project_documents" ADD COLUMN "content_updated_by" text;--> statement-breakpoint
ALTER TABLE "event_project_documents" ADD COLUMN "content_updated_at" timestamp with time zone;