-- Cotisation renewal (modules/cotisants) — singleton content for the mobile
-- "Renouvelle ta cotisation" page: markdown instructions + an optional online-
-- payment CTA (HelloAsso/Stripe link) gated by a toggle (default OFF, cash-only
-- today). Greenfield; no backfill.

CREATE TABLE IF NOT EXISTS "cotisation_renewal" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "title" text DEFAULT '' NOT NULL,
  "body" text DEFAULT '' NOT NULL,
  "online_payment_enabled" boolean DEFAULT false NOT NULL,
  "online_payment_url" text,
  "online_payment_label" text,
  "updated_by" text
);
