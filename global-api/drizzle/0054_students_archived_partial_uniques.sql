-- Make the students identity unique indexes PARTIAL (archived_at IS NULL).
--
-- Bug fixed: "deleting" a student in the dashboard is a SOFT archive (sets
-- archived_at). With non-partial unique indexes, the archived row keeps
-- reserving its user_id / school_email / matricule / bde_email. The resolver
-- (StudentResolverService.match) only matches non-archived rows, so on the
-- person's next login the SessionGuard auto-claim tries to INSERT a fresh row
-- with the same user_id/email, hits the unique index, and the error is
-- swallowed — leaving them with no student profile and onboarding then failing
-- with "Aucun profil étudiant n'est lié à ce compte." Making the uniques
-- partial lets a returning/re-created student reclaim those keys.
--
-- Pre-condition: no two NON-archived students currently share any of these keys
-- (they couldn't, given the old non-partial uniques). Safe drop + recreate.

DROP INDEX IF EXISTS "students_school_email_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "students_school_email_uniq"
  ON "students" ("school_email")
  WHERE "archived_at" IS NULL;--> statement-breakpoint

DROP INDEX IF EXISTS "students_bde_email_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "students_bde_email_uniq"
  ON "students" ("bde_email")
  WHERE "archived_at" IS NULL;--> statement-breakpoint

DROP INDEX IF EXISTS "students_user_id_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "students_user_id_uniq"
  ON "students" ("user_id")
  WHERE "archived_at" IS NULL;--> statement-breakpoint

DROP INDEX IF EXISTS "students_matricule_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "students_matricule_uniq"
  ON "students" ("matricule")
  WHERE "archived_at" IS NULL;
