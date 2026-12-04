-- Retire the cotisation batches that were emptied while still open (GENERAL-137).
--
-- `recompute` used to rewrite an emptied batch's line to "Cotisations BDE, 0 x
-- ..." at 0,00 and leave it in compta détaillée, still holding the open
-- (day, method) slot. It now archives the line and locks the batch itself; this
-- file does the same for the rows that predate the fix. Production on
-- 2026-10-11 had five: 2026-09-11 SumUp, 2026-09-14 / 09-29 / 09-30 / 10-02 Lydia.
--
-- Stated as a rule, like 0107. A verified or reconciled line is left alone: it
-- is the treasurer's, and `settleLock` freezes it on the next touch anyway. The
-- caisse leg goes with the line, as `TransactionCashLegService.sync` would do;
-- none of the five production rows is espèces, the arm is for other databases.
WITH emptied AS (
  SELECT b."id", b."transaction_id"
  FROM "cotisation_batches" b
  JOIN "transactions" t ON t."id" = b."transaction_id"
  WHERE b."deleted_at" IS NULL
    AND b."locked_at" IS NULL
    AND t."deleted_at" IS NULL
    AND t."verified" = false
    AND NOT EXISTS (SELECT 1 FROM "reconciliations" r WHERE r."transaction_id" = t."id")
    AND NOT EXISTS (
      SELECT 1 FROM "cotisants" c
      WHERE c."batch_id" = b."id" AND c."archived_at" IS NULL
    )
    AND NOT EXISTS (
      SELECT 1 FROM "cotisation_upgrades" u
      JOIN "cotisants" c ON c."id" = u."cotisant_id"
      WHERE u."batch_id" = b."id" AND c."archived_at" IS NULL
    )
),
lines AS (
  UPDATE "transactions"
  SET "deleted_at" = now(), "updated_at" = now()
  WHERE "id" IN (SELECT "transaction_id" FROM emptied)
),
caisse AS (
  UPDATE "cash_movements"
  SET "deleted_at" = now(), "updated_at" = now()
  WHERE "source_type" = 'TRANSACTION'
    AND "deleted_at" IS NULL
    AND "source_id" IN (SELECT "transaction_id" FROM emptied)
)
UPDATE "cotisation_batches"
SET "locked_at" = now(), "locked_reason" = 'line-archived', "updated_at" = now()
WHERE "id" IN (SELECT "id" FROM emptied);
