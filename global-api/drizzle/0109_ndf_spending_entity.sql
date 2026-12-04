-- NDF: charge the note de frais to a spending entity.
--
-- `submitted_for_org_id` says WHICH ORG the cost belongs to, which is as fine a
-- grain as an NDF has ever had. The Bilan groups by spending entity, so every
-- other money row already names one and an NDF was the odd one out: the
-- auto-EXPENSE transaction it produces had to fall back to the org's ORG_LINE,
-- collapsing a pôle's spend and an event's spend into "the BDE".
--
-- Nullable, and deliberately WITHOUT a default: `ADD COLUMN ... DEFAULT` fills
-- existing rows, and there is no honest value to fill historical NDFs with.
-- They keep NULL and the ORG_LINE fallback keeps serving them; only new
-- submissions are required to name a line.
--
-- `ON DELETE restrict` matches spending_entities' own convention: lines are
-- archived (deleted_at), never removed, so this only guards against a hard
-- delete that would orphan an NDF's imputation.
ALTER TABLE "expense_reports" ADD COLUMN "spending_entity_id" uuid;
--> statement-breakpoint
ALTER TABLE "expense_reports" ADD CONSTRAINT "expense_reports_spending_entity_id_spending_entities_id_fk"
  FOREIGN KEY ("spending_entity_id") REFERENCES "spending_entities"("id") ON DELETE restrict;
--> statement-breakpoint
CREATE INDEX "expense_reports_spending_entity_idx" ON "expense_reports" ("spending_entity_id");
