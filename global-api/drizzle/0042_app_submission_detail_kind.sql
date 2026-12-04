-- Add the AC_DETAIL submission kind (the A&C "detail page": carousel images +
-- body text), alongside the existing AC_PROFILE card. PG 16 allows ADD VALUE
-- inside a transaction; it just isn't usable until the migration commits.
ALTER TYPE "public"."app_submission_kind" ADD VALUE IF NOT EXISTS 'AC_DETAIL';
