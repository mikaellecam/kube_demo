-- Mobile student onboarding: store date of birth and mark onboarding completion.
-- Both nullable so existing rows / ghosts stay valid.
ALTER TABLE "students" ADD COLUMN IF NOT EXISTS "birth_date" date;--> statement-breakpoint
ALTER TABLE "students" ADD COLUMN IF NOT EXISTS "onboarded_at" timestamp with time zone;
