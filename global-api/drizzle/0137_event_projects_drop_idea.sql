-- Reordered from drizzle-kit's output, same end state: its SET DEFAULT came
-- first, so the default still referenced the old type and DROP TYPE failed
-- ("cannot drop type ... because other objects depend on it").
ALTER TABLE "public"."event_projects" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "public"."event_projects" ALTER COLUMN "status" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."event_project_status";--> statement-breakpoint
CREATE TYPE "public"."event_project_status" AS ENUM('PREPARATION', 'READY', 'DONE', 'CLOSED');--> statement-breakpoint
ALTER TABLE "public"."event_projects" ALTER COLUMN "status" SET DATA TYPE "public"."event_project_status" USING "status"::"public"."event_project_status";--> statement-breakpoint
ALTER TABLE "event_projects" ALTER COLUMN "status" SET DEFAULT 'PREPARATION';
