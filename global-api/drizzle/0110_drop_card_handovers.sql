-- The "Demander la Carte Bleue" workflow is removed: the request form, the
-- treasurer's review queue and the holder log all go. The table held the only
-- copy of who held the physical card and when, so this DROP is irreversible
-- outside a backup restore. `card_handovers` was also pulled from the ten-year
-- accounting dump list in ops/backup/bin/dump.sh in the same change.
--
-- `audit_logs` rows with entity_type = 'card_handover' are left alone: the audit
-- trail is append-only and records that the actions happened, which stays true.
DROP TABLE IF EXISTS "card_handovers";--> statement-breakpoint
DROP TYPE IF EXISTS "public"."card_handover_status";
