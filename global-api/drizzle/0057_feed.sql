-- News feed (modules/application/feed) — the global "Actus" timeline shown as the
-- mobile app's first screen. A&C posts are BDE-moderated (DRAFT → PENDING →
-- APPROVED/REJECTED); BDE/BDI posts are inserted already APPROVED. Event owners can
-- cross-post an event into the feed (EVENT_ANNOUNCEMENT rows). Greenfield; no backfill.

-- ── Enums ───────────────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE "public"."feed_post_kind" AS ENUM ('ARTICLE', 'EVENT_ANNOUNCEMENT');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."feed_post_status" AS ENUM ('DRAFT', 'PENDING', 'APPROVED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- ── feed_posts ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "feed_posts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "kind" "feed_post_kind" DEFAULT 'ARTICLE' NOT NULL,
  "author_org_id" uuid,
  "event_id" uuid,
  "title" text NOT NULL,
  "body" text DEFAULT '' NOT NULL,
  "cover_image_url" text,
  "moderation_status" "feed_post_status" DEFAULT 'DRAFT' NOT NULL,
  "pinned_at" timestamp with time zone,
  "pushed_at" timestamp with time zone,
  "submitted_by" text,
  "submitted_at" timestamp with time zone,
  "reviewed_by" text,
  "reviewed_at" timestamp with time zone,
  "rejection_reason" text,
  "published_at" timestamp with time zone,
  "created_by" text NOT NULL
);--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "feed_posts" ADD CONSTRAINT "feed_posts_author_org_id_organizations_id_fk"
    FOREIGN KEY ("author_org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "feed_posts" ADD CONSTRAINT "feed_posts_event_id_events_id_fk"
    FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "feed_posts_timeline_idx" ON "feed_posts" ("moderation_status", "pinned_at", "published_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feed_posts_author_idx" ON "feed_posts" ("author_org_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feed_posts_moderation_idx" ON "feed_posts" ("moderation_status");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "feed_posts_event_uniq" ON "feed_posts" ("event_id") WHERE "kind" = 'EVENT_ANNOUNCEMENT' and "deleted_at" is null;--> statement-breakpoint

-- ── events: opt-in cross-post flag ──────────────────────────
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "also_post_to_feed" boolean DEFAULT false NOT NULL;
