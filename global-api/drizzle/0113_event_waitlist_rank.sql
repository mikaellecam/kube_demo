-- GENERAL-13: an organiser may show waitlisted students their place in line.
-- `false` on existing rows is the truth (no event had the option), so the
-- column takes its default directly.
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "show_waitlist_rank" boolean DEFAULT false NOT NULL;
