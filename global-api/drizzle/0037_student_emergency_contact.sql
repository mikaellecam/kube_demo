-- Student self-service settings: emergency contact ("Ta daronne") — phone +
-- relation. Both nullable; collected optionally from the mobile settings screen.
ALTER TABLE "students" ADD COLUMN IF NOT EXISTS "emergency_contact_phone" text;--> statement-breakpoint
ALTER TABLE "students" ADD COLUMN IF NOT EXISTS "emergency_contact_relation" text;
