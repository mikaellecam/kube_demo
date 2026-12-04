-- Budget prévisionnel: what an organization PLANS to take in and spend.
--
-- Greenfield, no backfill, and nothing above depends on it.
--
-- Why not `budget_allocations`, which is already "the budget table": that one
-- holds ONE allocated amount per spending entity per mandate year, with a unique
-- constraint on the pair and no direction. It is the BDE saying "here is your
-- subvention", which is a single number the BDE decides and the org cannot
-- write. A prévisionnel is the opposite in every respect: many lines, both
-- directions, authored by the organization, and about money the BDE never sees.
-- Bolting a direction and a repeatable key onto `budget_allocations` would make
-- one table mean two things and break the unique constraint the mandate report
-- relies on.
--
-- Both org types get one. A club's runs on the BDE mandate window (Feb→Feb,
-- since its réalisé comes from the BDE's ledger); an association's on its own
-- exercice (1 Sept → 31 Aug). `mandate_year` carries the same "YYYY-YYYY" label
-- either way, because `currentForOrg` rolls both over in August; only the window
-- the réalisé is summed over differs.

CREATE TABLE IF NOT EXISTS "org_budget_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,

  "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE restrict,

  -- "YYYY-YYYY". A plain string, like `budget_allocations.mandate_year`, and
  -- validated the same way by MandateService rather than by a constraint here.
  "mandate_year" text NOT NULL,

  -- NULL means a line for the year as a whole ("Cotisations des membres");
  -- set means a line for one event or activity ("Gala"). ON DELETE SET NULL so
  -- archiving an event's line degrades the forecast to a year-level row instead
  -- of deleting the plan.
  "spending_entity_id" uuid REFERENCES "spending_entities"("id") ON DELETE set null,

  -- Reuses `transaction_direction`, deliberately: a forecast line and the real
  -- rows it is compared against must not be able to disagree about what INCOME
  -- means.
  "direction" "transaction_direction" NOT NULL,

  "label" text NOT NULL,
  -- Positive, like every other amount in this module. `direction` carries the
  -- sign (see the Amount Storage rule in global-api/CLAUDE.md).
  "planned_amount" numeric(10, 2) NOT NULL,
  "comments" text
);--> statement-breakpoint

-- Every read is "this org's plan for this year", so the index matches it.
CREATE INDEX IF NOT EXISTS "org_budget_lines_org_year_idx"
  ON "org_budget_lines" ("org_id", "mandate_year");--> statement-breakpoint

-- Deliberately NOT unique on (org, year, entity, direction): an org may plan
-- several lines against the same event ("Gala: salle", "Gala: traiteur"), which
-- is the whole point of a line-by-line forecast.
CREATE INDEX IF NOT EXISTS "org_budget_lines_entity_idx"
  ON "org_budget_lines" ("spending_entity_id");
