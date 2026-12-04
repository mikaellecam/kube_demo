-- Repair the cotisation batches whose ledger line was archived from the ledger.
--
-- THE BUG. `DELETE /treasury/transactions/:id` had no `sourceType` guard, so a
-- "Cotisations BDE, N x ..." line could be archived from compta détaillée like
-- any other row. That line is not a row of its own: it is the live SUM of the
-- cotisations pointing at its batch, and the BATCH is what holds the single
-- open slot for its (day, method) in `cotisation_batches_open_uniq`.
--
-- Archiving the line left the batch open with `locked_at IS NULL`, because
-- `lockReason` read the transaction by id with NO `deleted_at` filter and a
-- tombstone is neither verified nor reconciled. So the slot was never released,
-- every later cotisation for that day attached to the deleted row, and
-- `recompute` went on rewriting the amount of something filtered out of the
-- ledger, the Bilan and the contrôle. Money recorded, money invisible, nothing
-- logged.
--
-- Found in production 2026-09-23: five batches in this state, one of them
-- 2026-09-21 LYDIA carrying 18 live cotisations and 300,00 EUR.
--
-- The code fix ships with this: `lockReason` now reports a missing or archived
-- line (`settledBatchIds` always did, the two disagreed about the same row),
-- and `TransactionsService.archive` refuses a COTISATION_BATCH line outright.
-- This file repairs the rows that predate both.

-- 1) Bring back the lines that still carry live cotisations.
--
--    Stated as a rule rather than patched by id, because the state itself is
--    the thing that must not exist: a batch with live members and no visible
--    line is money missing from the books. Amount and label are deliberately
--    NOT touched. `recompute` never checked `deleted_at` either, so it kept the
--    archived row in sync with its members all along, and rewriting it here
--    would be a second guess at a number that is already right. Verify after
--    applying: the 2026-09-21 Lydia line must read 300,00 EUR for 18 members.
UPDATE "transactions" AS t
SET "deleted_at" = NULL,
    "updated_at" = now()
FROM "cotisation_batches" AS b
WHERE b."transaction_id" = t."id"
  AND b."deleted_at" IS NULL
  AND b."locked_at" IS NULL
  AND t."deleted_at" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "cotisants" c
    WHERE c."batch_id" = b."id" AND c."archived_at" IS NULL
  );

-- 2) Lock whatever is still orphaned, so it releases its (day, method) slot.
--
--    After step 1 these are the batches with no live cotisations: nothing to
--    bring back, and their line was archived on purpose during the treasury
--    rework of September 2026. Locking rather than deleting the batch keeps the
--    row readable, and is exactly what the service now does by itself the next
--    time anything touches one. The partial unique index is scoped to
--    `locked_at IS NULL`, so this frees the slot and the next payment on that
--    day opens a fresh batch with a fresh line.
--
--    `line-missing` covers the batches whose transaction row was deleted
--    outright, where the FK's ON DELETE SET NULL nulled the column. Those lost
--    the payment even more quietly: `claimBatch` answered null and the
--    cotisation was recorded with no batch at all. There are none in production
--    today (verified), the arm is here so the repair is complete on any
--    database.
UPDATE "cotisation_batches" AS b
SET "locked_at" = now(),
    "locked_reason" = CASE WHEN b."transaction_id" IS NULL THEN 'line-missing' ELSE 'line-archived' END,
    "updated_at" = now()
WHERE b."deleted_at" IS NULL
  AND b."locked_at" IS NULL
  AND (
    b."transaction_id" IS NULL
    OR EXISTS (
      SELECT 1 FROM "transactions" t
      WHERE t."id" = b."transaction_id" AND t."deleted_at" IS NOT NULL
    )
  );
