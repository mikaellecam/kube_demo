-- Sprint 7 — drop the legacy free-text `category` column on cash_movements.
-- Kept since Sprint 3 as a transition window so any pre-migration cash
-- movements still showed their original tag while the treasury team
-- re-categorized them via the new `category_id` FK. By the time we reach
-- Sprint 7 the migration is done and the column is dead weight.
--
-- Safety: only drops if the column exists. If a legacy row still has a
-- non-NULL `category` and no `category_id`, the data is preserved in the
-- audit log (every cash_movement insert/update went through the audited
-- interceptor since Sprint 3) — no defensive backfill is performed here.

ALTER TABLE "cash_movements" DROP COLUMN IF EXISTS "category";
