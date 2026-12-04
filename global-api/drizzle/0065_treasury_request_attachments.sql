-- Supporting documents on A&C treasury requests — a devis on a spend request, a
-- receipt or bank slip on an income declaration. Same shape and ceiling as
-- `expense_report_attachments` (5 files, stored under
-- uploads/treasury-requests/<request_id>/), so the two money-with-paperwork
-- flows stay recognisably the same.
--
-- Files are attached at submission only: a request under review must not change
-- underneath the treasurer deciding on it.

CREATE TABLE IF NOT EXISTS "treasury_request_attachments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "treasury_request_id" uuid NOT NULL REFERENCES "treasury_requests"("id"),
  "slot" integer NOT NULL,
  "filename" text NOT NULL,
  "mime_type" text NOT NULL,
  "file_path" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "treasury_request_attachments_request_idx"
  ON "treasury_request_attachments" ("treasury_request_id", "slot");
