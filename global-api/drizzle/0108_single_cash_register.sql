-- One caisse per set of books.
--
-- Two registers ("Grosse Caisse" / "Petite Caisse") were a v0 Excel habit that
-- the BDE never actually kept: one physical cash box, two columns on a sheet.
-- Everything built on the plural, the register picker, the rename dialog, the
-- caisse-to-caisse transfer, the "Plusieurs caisses existent" 400, is machinery
-- for a distinction that does not exist.
--
-- 0102 already regenerated all the money into ONE register per set of books,
-- the oldest live one, so in practice a surplus register holds only what was
-- typed by hand since. This merges whatever is left and makes a second one
-- impossible.
--
-- NOT REVERSIBLE, unlike 0102. Step 3 overwrites cash_register_id, so the
-- losing register ids are gone from cash_movements and no undo can put a
-- movement back where it came from. Take a dump first if that matters.
--
-- The 'TRANSFER' value STAYS in the cash_movement_type enum. Postgres cannot
-- drop an enum value without recreating the type and every column that uses it,
-- and the archived rows from step 1 still carry it. It becomes unreachable
-- instead: no DTO offers it and no code writes it.

-- 1. Archive the live transfers, while both legs still name their own register.
--    A transfer is only ever written as a balanced pair in one statement (out of
--    one register, into the other, same books), so archiving both legs moves no
--    balance anywhere. Doing it before step 3 also keeps them from surviving as
--    an entrée and a sortie of equal amount on the single caisse.
UPDATE "cash_movements"
   SET "deleted_at" = now(), "updated_at" = now()
 WHERE "type" = 'TRANSFER' AND "deleted_at" IS NULL;
--> statement-breakpoint

-- 2. Every set of books keeps its oldest register, and that one is live.
--    Same tiebreak 0102 used. The `deleted_at IS NULL` sort key first means a
--    live register always wins over an older archived one; the fallback covers
--    books whose only register had been archived, whose movements would
--    otherwise have nowhere to point after step 4.
WITH keeper AS (
  SELECT DISTINCT ON ("owner_org_id") "owner_org_id", "id"
    FROM "cash_registers"
   ORDER BY "owner_org_id", ("deleted_at" IS NULL) DESC, "created_at" ASC, "id" ASC
)
UPDATE "cash_registers" r
   SET "deleted_at" = NULL, "updated_at" = now()
  FROM keeper k
 WHERE r."id" = k."id" AND r."deleted_at" IS NOT NULL;
--> statement-breakpoint

-- 3. Re-point every movement at its books' keeper, ARCHIVED MOVEMENTS INCLUDED.
--    Not only so that un-deleting one lands somewhere that still exists, but so
--    that step 4 leaves no row pointing at an archived register: the contrôle
--    screen scopes movements through cash_registers without filtering deleted
--    ones, so such a row would count towards the balance while being invisible
--    on the caisse page.
WITH keeper AS (
  SELECT DISTINCT ON ("owner_org_id") "owner_org_id", "id"
    FROM "cash_registers"
   WHERE "deleted_at" IS NULL
   ORDER BY "owner_org_id", "created_at" ASC, "id" ASC
)
UPDATE "cash_movements" m
   SET "cash_register_id" = k."id"
  FROM "cash_registers" r
  JOIN keeper k ON k."owner_org_id" = r."owner_org_id"
 WHERE r."id" = m."cash_register_id"
   AND m."cash_register_id" <> k."id";
--> statement-breakpoint

-- 4. Archive every register that is not its books' keeper. Nothing references
--    them any more: app_settings.cotisation_cash_register_id, the last foreign
--    key into this table other than cash_movements', went in 0103.
WITH keeper AS (
  SELECT DISTINCT ON ("owner_org_id") "owner_org_id", "id"
    FROM "cash_registers"
   WHERE "deleted_at" IS NULL
   ORDER BY "owner_org_id", "created_at" ASC, "id" ASC
)
UPDATE "cash_registers" r
   SET "deleted_at" = now(), "updated_at" = now()
  FROM keeper k
 WHERE k."owner_org_id" = r."owner_org_id"
   AND r."id" <> k."id"
   AND r."deleted_at" IS NULL;
--> statement-breakpoint

-- 5. The second leg of a transfer, and the name. The name IS the distinction:
--    with one caisse per books there is nothing to tell apart, and a column
--    frozen to "Caisse" would only be somewhere for "Petite Caisse" to survive.
--    Dropping the column drops its foreign key with it.
ALTER TABLE "cash_movements" DROP COLUMN IF EXISTS "target_register_id";
--> statement-breakpoint
ALTER TABLE "cash_registers" DROP COLUMN IF EXISTS "name";
--> statement-breakpoint

-- 6. Make a second caisse impossible. Partial, so the surplus registers step 4
--    archived do not violate it. It is also what makes find-or-create on first
--    use race-safe: two concurrent ESPECES lines on books with no caisse yet
--    cannot both insert one.
CREATE UNIQUE INDEX IF NOT EXISTS "cash_registers_owner_uniq"
    ON "cash_registers" ("owner_org_id") WHERE "deleted_at" IS NULL;
