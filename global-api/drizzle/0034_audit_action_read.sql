-- Add a READ audit action so sensitive reads (e.g. revealing an NDF's full
-- IBAN) leave an audit trail. Safe inside a transaction on PG 12+ because the
-- new value is not used within this same migration.
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'READ';
