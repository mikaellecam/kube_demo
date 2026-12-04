-- Sprint 8 — remove the `categories` abstraction entirely.
--
-- Categories duplicated the spending-entity axis: the v0 import twinned every
-- category 1:1 with an identically-named spending entity, all typed BOTH, so a
-- category carried no independent "kind of spend" meaning. Categories were also
-- never a reporting axis — the Bilan and Mandate report group solely by
-- spending_entity_id, budgets key on spending_entity_id, and the
-- category -> spending_entity denormalisation onto transactions was never
-- actually implemented. Direction is already a first-class column on every
-- ledger row, so the category type-guard was inert.
--
-- A real, orthogonal "nature of spend" chart of accounts (no entity link, real
-- INCOME/EXPENSE types, surfaced as a second Bilan grouping) can be added
-- cleanly later if cross-entity analytics are ever needed — it would not reuse
-- these rows, so there is nothing to preserve.

-- 1. Drop the FK columns. DROP COLUMN also drops the FK constraint and any
--    index on the column (transactions_category_idx, cash_movements_category_idx).
ALTER TABLE "transactions" DROP COLUMN IF EXISTS "category_id";
ALTER TABLE "bank_entries" DROP COLUMN IF EXISTS "category_id";
ALTER TABLE "cash_movements" DROP COLUMN IF EXISTS "category_id";

-- 2. Drop the categories table (its own FK to spending_entities goes with it).
DROP TABLE IF EXISTS "categories";

-- 3. Drop the now-unused enums.
DROP TYPE IF EXISTS "category_type";
DROP TYPE IF EXISTS "category_status";
