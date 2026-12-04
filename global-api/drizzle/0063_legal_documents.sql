-- Legal documents (modules/settings) — BDE-authored markdown rendered natively
-- in the mobile app. One row per slug, created on first save from the dashboard;
-- an empty body means "not written yet" and hides the document from students, so
-- no rows are seeded here.
--
-- The same text is also published on bde.insahdf.fr by hand — the two are not
-- wired together (the website is a separate static site with no link to this
-- API), which is why the dashboard editor reminds the author after every save.

DO $$ BEGIN
  CREATE TYPE "legal_document_slug" AS ENUM ('privacy-policy', 'terms', 'legal-notice');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "legal_documents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "slug" "legal_document_slug" NOT NULL,
  "title" text DEFAULT '' NOT NULL,
  "body" text DEFAULT '' NOT NULL,
  "updated_by" text,
  CONSTRAINT "legal_documents_slug_unique" UNIQUE("slug")
);
