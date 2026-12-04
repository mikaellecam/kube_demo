-- Events domain (modules/events) — the unified Event object + sealed-FCFS
-- registrations.
--
-- An event is created by its owning org, BDE-moderated (moderation_status)
-- before students see it, and — for shotguns — its results stay sealed until
-- the owner publishes them (publication_status; orthogonal to moderation).
-- Registration mode is OPEN (capacity NULL = unlimited "libre") or SHOTGUN
-- (capacity = spot cap + waitlist). No registration window (opens_at NULL) =
-- informational event (no signup). Greenfield: no backfill.

-- ── Enums ───────────────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE "public"."event_registration_mode" AS ENUM ('OPEN', 'SHOTGUN');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."event_moderation_status" AS ENUM ('DRAFT', 'PENDING', 'APPROVED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."event_publication_status" AS ENUM ('NOT_PUBLISHED', 'PUBLISHED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."event_registration_status" AS ENUM ('REGISTERED', 'CONFIRMED', 'WAITLISTED', 'REJECTED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- ── events ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "owner_org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE RESTRICT,
  "owner_pole_id" uuid REFERENCES "bde_poles"("id") ON DELETE SET NULL,
  "spending_entity_id" uuid REFERENCES "spending_entities"("id") ON DELETE SET NULL,
  "title" text NOT NULL,
  "description" text,
  "location" text,
  "cover_image_url" text,
  "starts_at" timestamp with time zone NOT NULL,
  "ends_at" timestamp with time zone,
  "registration_mode" "public"."event_registration_mode" DEFAULT 'OPEN' NOT NULL,
  "capacity" integer,
  "opens_at" timestamp with time zone,
  "closes_at" timestamp with time zone,
  "moderation_status" "public"."event_moderation_status" DEFAULT 'DRAFT' NOT NULL,
  "publication_status" "public"."event_publication_status" DEFAULT 'NOT_PUBLISHED' NOT NULL,
  "cotisants_only" boolean DEFAULT false NOT NULL,
  "form_schema" jsonb DEFAULT '{"version":1,"fields":[]}'::jsonb NOT NULL,
  "submitted_by" text,
  "submitted_at" timestamp with time zone,
  "reviewed_by" text,
  "reviewed_at" timestamp with time zone,
  "rejection_reason" text,
  "published_by" text,
  "published_at" timestamp with time zone,
  "created_by" text NOT NULL,
  CONSTRAINT "events_capacity_positive" CHECK ("capacity" IS NULL OR "capacity" > 0),
  CONSTRAINT "events_mode_capacity_consistent" CHECK (("registration_mode" = 'SHOTGUN') = ("capacity" IS NOT NULL))
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "events_owner_idx" ON "events" ("owner_org_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "events_moderation_idx" ON "events" ("moderation_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "events_visible_idx" ON "events" ("moderation_status","starts_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "events_pole_idx" ON "events" ("owner_pole_id");--> statement-breakpoint

-- ── event_registrations ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS "event_registrations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "event_id" uuid NOT NULL REFERENCES "events"("id") ON DELETE CASCADE,
  "student_id" uuid NOT NULL REFERENCES "students"("id") ON DELETE RESTRICT,
  "status" "public"."event_registration_status" DEFAULT 'REGISTERED' NOT NULL,
  "registered_at" timestamp with time zone DEFAULT now() NOT NULL,
  "answers" jsonb,
  "decided_at" timestamp with time zone,
  "cancelled_at" timestamp with time zone
);--> statement-breakpoint

-- One active registration per (event, student); CANCELLED rows free the slot.
CREATE UNIQUE INDEX IF NOT EXISTS "event_registrations_one_active_uniq" ON "event_registrations" ("event_id","student_id") WHERE "status" <> 'CANCELLED' and "deleted_at" is null;--> statement-breakpoint
-- Sealed-FCFS ordering key + owner-list pagination.
CREATE INDEX IF NOT EXISTS "event_registrations_fcfs_idx" ON "event_registrations" ("event_id","registered_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "event_registrations_student_idx" ON "event_registrations" ("student_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "event_registrations_status_idx" ON "event_registrations" ("event_id","status");
