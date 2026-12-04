-- NDF submission kill-switch, on the app_settings singleton (modules/settings).
--
-- Lets the treasurer close note-de-frais submission from Trésorerie → Notes de
-- frais and point claimants at an external form while it is closed. Enforced in
-- ExpenseReportsService.create(), so the API is shut too, not just the dialog.
--
-- Sits on app_settings rather than in a new table for the same reason the
-- cotisation prices do: it is one more piece of BDE-editable global config, and
-- app_settings grows by adding columns.
--
-- On PG 11+ the DEFAULT false is written into the row that already exists. That
-- is the intended value here (submission was open before this migration), not
-- fabricated history.

ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "ndf_submissions_blocked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "ndf_blocked_message" text;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN IF NOT EXISTS "ndf_blocked_url" text;
