-- Items lose their description field: notes are enough (feedback on the preview).
-- Anything already typed in a description is kept by appending it to the item's
-- notes, after a blank line when there are notes already. The column is dropped
-- by the next migration.
UPDATE "inventory_items"
SET "notes" = CASE
    WHEN "notes" IS NULL OR btrim("notes") = '' THEN btrim("description")
    ELSE "notes" || E'\n\n' || btrim("description")
  END,
  "updated_at" = now()
WHERE "description" IS NOT NULL AND btrim("description") <> '';
