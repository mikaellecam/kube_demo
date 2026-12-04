-- Rebuild the caisse from the compta détaillée.
--
-- The caisse stops being a book somebody keeps in parallel and becomes a
-- projection of the ledger: every line paid in ESPECES owns one cash movement,
-- keyed ('TRANSACTION', transactions.id). Before that rule can hold on the
-- existing data, the two books have to be made to agree, and today they do not:
-- cotisations and permanences wrote their caisse leg, hand-typed ESPECES lines
-- never did, and hand-typed caisse movements have no ledger counterpart at all.
-- Backfilling on top of that would double-count every euro that WAS entered by
-- hand on both sides.
--
-- So: archive everything, then regenerate. This is what "on retire toutes les
-- actions des caisses, elles se rempliront en fonction des ajouts dans compta
-- détaillée" means in SQL.
--
-- REVERSIBLE. The purge is the soft delete used everywhere else in treasury, so
-- nothing is destroyed. To undo the whole migration:
--   DELETE FROM cash_movements WHERE source_type = 'TRANSACTION'
--                                AND created_by = 'system:rebuild';
--   UPDATE cash_movements SET deleted_at = NULL
--    WHERE deleted_at >= '<the date this ran>';
--
-- Two consequences worth knowing before running it:
--   * A register's INITIAL opening movement is archived with the rest. The
--     caisse's starting cash must be re-entered as a compta line in ESPECES
--     ("Solde initial caisse"), which then mirrors back down. Entering it as a
--     REEQUILIBRAGE would put it on the bank side and leave a permanent écart.
--   * Money is regenerated into ONE register per set of books, the oldest live
--     one. Anything that belongs in a second register is moved afterwards with
--     the existing caisse-to-caisse transfer.

-- 1. Archive every live movement. Freeing the partial unique index
--    cash_movements_source_uniq (which is scoped to deleted_at IS NULL) is what
--    lets step 2 re-key the old COTISATION_BATCH / PERMANENCE_BATCH rows as
--    TRANSACTION rows without colliding with them.
UPDATE "cash_movements"
   SET "deleted_at" = now(), "updated_at" = now()
 WHERE "deleted_at" IS NULL;
--> statement-breakpoint

-- 2. One movement per live ESPECES ledger line, into the oldest live register
--    of the books that line belongs to. Books with no register at all are
--    skipped and will show up as an écart caisse on the contrôle screen, which
--    is the intended way to find them.
--
--    Only pre-existing cash_movement_type values are named here: 'BANQUE' was
--    added by 0101 in this same transaction and cannot be used until it commits.
WITH "target_register" AS (
  SELECT DISTINCT ON ("owner_org_id")
         "owner_org_id",
         "id" AS "register_id"
    FROM "cash_registers"
   WHERE "deleted_at" IS NULL
   ORDER BY "owner_org_id", "created_at" ASC, "id" ASC
)
INSERT INTO "cash_movements" (
  "cash_register_id", "date", "description", "type",
  "amount_in", "amount_out", "created_by", "source_type", "source_id"
)
SELECT
  "r"."register_id",
  "t"."date",
  "t"."label",
  -- Prefix match, not equality, so this agrees with `movementType()` in
  -- transaction-cash-leg.service.ts. Equality would badge a COTISATION_REFUND
  -- line WITHDRAWAL here and COTISATION from then on, for the same row.
  (CASE
     WHEN "t"."source_type" LIKE 'COTISATION%' THEN 'COTISATION'
     WHEN "t"."source_type" LIKE 'PERMANENCE%' THEN 'PERMANENCE'
     ELSE CASE WHEN "t"."direction" = 'INCOME' THEN 'DEPOSIT' ELSE 'WITHDRAWAL' END
   END)::"cash_movement_type",
  CASE WHEN "t"."direction" = 'INCOME' THEN "t"."amount" ELSE 0 END,
  CASE WHEN "t"."direction" = 'INCOME' THEN 0 ELSE "t"."amount" END,
  'system:rebuild',
  'TRANSACTION',
  "t"."id"
FROM "transactions" "t"
JOIN "target_register" "r" ON "r"."owner_org_id" = "t"."owner_org_id"
WHERE "t"."payment_method" = 'ESPECES'
  AND "t"."deleted_at" IS NULL;
