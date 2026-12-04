ALTER TABLE "event_projects" ALTER COLUMN "type_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "event_projects" DROP COLUMN "type";--> statement-breakpoint
DROP TYPE "public"."event_project_type";