-- BDE pôles, roles & roster members.
--
-- Introduces the internal BDE team structure:
--   - bde_roles: admin-editable list of roles scoped to BUREAU or POLE
--   - bde_poles: teams within the BDE; the bureau is a special pôle
--   - bde_pole_members: roster per pôle per mandate year
--     one student per mandate year (partial unique index)

-- ── Role scope enum ─────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE "public"."bde_role_scope" AS ENUM ('BUREAU', 'POLE');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- ── Roles table ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "bde_roles" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "name" text NOT NULL,
  "scope" "public"."bde_role_scope" NOT NULL,
  "sort_order" integer NOT NULL DEFAULT 0
);--> statement-breakpoint

-- Seed default bureau roles
INSERT INTO "bde_roles" ("name", "scope", "sort_order") VALUES
  ('Président', 'BUREAU', 0),
  ('Vice-Président Interne', 'BUREAU', 1),
  ('Vice-Président Relation Externe', 'BUREAU', 2),
  ('Secrétaire', 'BUREAU', 3),
  ('Trésorier', 'BUREAU', 4),
  ('Vice-Trésorier', 'BUREAU', 5)
ON CONFLICT DO NOTHING;--> statement-breakpoint

-- Seed default pôle roles
INSERT INTO "bde_roles" ("name", "scope", "sort_order") VALUES
  ('Responsable', 'POLE', 0),
  ('VP', 'POLE', 1),
  ('Membre', 'POLE', 2)
ON CONFLICT DO NOTHING;--> statement-breakpoint

-- ── Pôles table ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "bde_poles" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "name" text NOT NULL,
  "slug" text NOT NULL UNIQUE,
  "is_bureau" boolean NOT NULL DEFAULT false
);--> statement-breakpoint

-- Seed the bureau pôle
INSERT INTO "bde_poles" ("name", "slug", "is_bureau")
VALUES ('Bureau', 'bureau', true)
ON CONFLICT DO NOTHING;--> statement-breakpoint

-- ── Pole members table ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS "bde_pole_members" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "pole_id" uuid NOT NULL REFERENCES "bde_poles"("id"),
  "student_id" uuid NOT NULL REFERENCES "students"("id"),
  "role_id" uuid NOT NULL REFERENCES "bde_roles"("id"),
  "mandate_year" text NOT NULL
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "bde_pole_members_student_mandate_uniq"
  ON "bde_pole_members" ("student_id", "mandate_year")
  WHERE "deleted_at" IS NULL;
