-- Saved reimbursement details (name/address/IBAN) reused across NDFs so a
-- contributor doesn't re-key them every time. Keyed by better-auth user id;
-- the IBAN is stored encrypted at rest (CryptoService, enc:v1:... format).
CREATE TABLE IF NOT EXISTS "reimbursement_profiles" (
	"user_id" text PRIMARY KEY NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
	"claimant_first_name" text NOT NULL,
	"claimant_last_name" text NOT NULL,
	"address" text NOT NULL,
	"postal_code" text NOT NULL,
	"city" text NOT NULL,
	"iban_encrypted" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
