-- V0 NDF migration — add submitted_for_org_id (V0 §7.8).

ALTER TABLE "expense_reports"
  ADD COLUMN IF NOT EXISTS "submitted_for_org_id" uuid
  REFERENCES "organizations"("id");
