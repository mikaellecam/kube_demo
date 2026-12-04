-- Bank statement import: the treasurer stops hand-typing the LCL export.
--
-- Three additions and one removal on `bank_entries`.
--
-- The removal first, because it is the one that needs justifying. `payment_method`
-- is a SHARED enum (CARTE / VIREMENT / LYDIA / SUMUP / ESPECES) whose meaning is
-- "how a student paid the BDE". A bank statement line carries something else
-- entirely: what the BANK did, in the bank's own words, which on an LCL export is
-- "Virement", "Prélèvement", or nothing at all for a fee or an account summary.
-- Those two vocabularies were never the same vocabulary, and forcing a
-- prélèvement into the nearest student payment method writes a value that is
-- simply false. `transactions` keeps the enum, which is where it belongs.
--
-- `operation_type` is TEXT and not an enum on purpose. The LCL layout is fixed,
-- but the set of words the bank puts in column C is not, and a new one must not
-- cost a migration. It also lets the treasurer sharpen a line to "Virement SumUp"
-- from the import preview, which no enum could express.

ALTER TABLE "bank_entries" ADD COLUMN IF NOT EXISTS "operation_type" text;--> statement-breakpoint

-- Lossless: every existing row keeps what it said, in French, as free text.
UPDATE "bank_entries" SET "operation_type" = CASE "payment_method"
  WHEN 'VIREMENT' THEN 'Virement'
  WHEN 'CARTE'    THEN 'Carte'
  WHEN 'ESPECES'  THEN 'Espèces'
  WHEN 'LYDIA'    THEN 'Lydia'
  WHEN 'SUMUP'    THEN 'SumUp'
END
WHERE "operation_type" IS NULL;--> statement-breakpoint

ALTER TABLE "bank_entries" DROP COLUMN IF EXISTS "payment_method";--> statement-breakpoint

-- Identifies ONE line of ONE bank statement, computed from the raw CSV line
-- before any correction the treasurer makes in the preview, so that fixing a
-- label does not make a re-import of the same file look like new money.
--
-- NULL means "not deduplicated": a hand-typed entry, or a line the treasurer
-- deliberately forced through despite the "déjà importé" warning because the
-- bank really did debit the same amount twice on the same day with the same
-- wording. The partial index below is what makes that escape hatch work.
ALTER TABLE "bank_entries" ADD COLUMN IF NOT EXISTS "import_fingerprint" text;--> statement-breakpoint

-- The concurrency backstop, not the duplicate DETECTOR. Detection is a value
-- match done in the service, because it must also catch the rows the treasurer
-- typed by hand before this feature existed, and those carry no fingerprint.
--
-- Partial on `deleted_at IS NULL` so that undoing an import and re-importing the
-- same file works, and on `IS NOT NULL` so that the many un-fingerprinted rows
-- never collide with each other.
CREATE UNIQUE INDEX IF NOT EXISTS "bank_entries_import_fingerprint_uniq"
  ON "bank_entries" ("owner_org_id", "import_fingerprint")
  WHERE "import_fingerprint" IS NOT NULL AND "deleted_at" IS NULL;--> statement-breakpoint

-- Groups the lines that came in together, so one wrong file is one undo rather
-- than sixty archivings. Deliberately NOT a foreign key to a statements table:
-- the statement's own metadata (filename, period, opening and closing balance,
-- drift) is verification material for the preview, not a record anything reads
-- back, and it is already written to `audit_logs.changes` at commit.
ALTER TABLE "bank_entries" ADD COLUMN IF NOT EXISTS "import_batch_id" uuid;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "bank_entries_import_batch_idx"
  ON "bank_entries" ("owner_org_id", "import_batch_id")
  WHERE "import_batch_id" IS NOT NULL;
