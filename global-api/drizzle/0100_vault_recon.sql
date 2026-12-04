-- The coffres report: Vaultwarden organization membership versus the platform's
-- own rosters.
--
-- Two tables, a run and its findings, following the shape `cotisation_imports` +
-- `cotisation_import_rows` already established for "a pass, and what it produced".
--
-- The enum is declared WORST FIRST. That ordering is load-bearing rather than
-- cosmetic: a Postgres enum sorts by declaration order, so the controller orders
-- findings by the column itself and the dashboard needs no severity map of its
-- own. Adding a kind later therefore means choosing its position, not appending.
--
-- `vault_recon_runs.snapshot_at` is the moment the export was generated, not the
-- moment the job ran, and its partial unique is the idempotency mechanism: the
-- export is produced once a night by the backup pipeline, so a retry, an
-- overlapping timer or a hand-run against the same file is a no-op instead of a
-- duplicate set of findings. Same reasoning as the charter reminder sweep, which
-- also leans on a constraint rather than a lock.

CREATE TYPE "vault_recon_finding_kind" AS ENUM (
  'SINGLE_OWNER',
  'NO_BREAK_GLASS',
  'STALE_MEMBER',
  'MISSING_ACCOUNT',
  'PENDING_INVITE',
  'UNMATCHED_ORG',
  'INACTIVE_ACCOUNT'
);

CREATE TABLE "vault_recon_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "snapshot_at" timestamp with time zone NOT NULL,
  "org_count" integer DEFAULT 0 NOT NULL,
  "membership_count" integer DEFAULT 0 NOT NULL,
  "finding_count" integer DEFAULT 0 NOT NULL,
  "critical_count" integer DEFAULT 0 NOT NULL,
  "summary" jsonb DEFAULT '{}'::jsonb NOT NULL
);

CREATE UNIQUE INDEX "vault_recon_runs_snapshot_uniq"
  ON "vault_recon_runs" ("snapshot_at")
  WHERE "deleted_at" IS NULL;

CREATE TABLE "vault_recon_findings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "run_id" uuid NOT NULL REFERENCES "vault_recon_runs"("id") ON DELETE CASCADE,
  "kind" "vault_recon_finding_kind" NOT NULL,
  -- Nullable on purpose. UNMATCHED_ORG is exactly the case where no organization
  -- resolved, and those are the coffres most likely to have been forgotten, so
  -- they must survive rather than be dropped by a NOT NULL.
  "org_id" uuid REFERENCES "organizations"("id") ON DELETE SET NULL,
  "vault_org_name" text NOT NULL,
  "email" text,
  "person_name" text,
  "detail" jsonb DEFAULT '{}'::jsonb NOT NULL
);

-- Every read is "the findings of one run", so the run is the leading column.
CREATE INDEX "vault_recon_findings_run_idx" ON "vault_recon_findings" ("run_id", "kind");
