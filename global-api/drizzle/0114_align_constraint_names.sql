-- GENERAL-87: align constraint names with the drizzle snapshot.
--
-- Migrations 0005 to 0113 were hand-written, so inline REFERENCES got
-- Postgres's default names (`<table>_<col>_fkey`) while drizzle names the same
-- FK `<table>_<col>_<ref>_<refcol>_fk`. Now that `db:generate` diffs against a
-- snapshot again, any generated DROP or ALTER of one of these FKs would name a
-- constraint that does not exist and fail the deploy. Renaming is metadata
-- only: no row is read or rewritten. Names over 63 bytes are truncated by
-- Postgres here and in every later statement alike, so they still match.
--
-- No IF EXISTS anywhere, on purpose: a database whose names differ from the
-- migration chain should stop here loudly, not half-align.
--
-- Also drops `bde_poles_slug_key`, the full UNIQUE (slug) that 0011 created
-- inline. 0031 meant to drop it in favour of the partial
-- `bde_poles_slug_active_uniq`, but named it `bde_poles_slug_unique`, and its
-- IF EXISTS swallowed the miss: a soft-deleted pole's slug was never reusable.
ALTER TABLE "ac_alumni" RENAME CONSTRAINT "ac_alumni_org_id_fkey" TO "ac_alumni_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_alumni" RENAME CONSTRAINT "ac_alumni_recorded_by_fkey" TO "ac_alumni_recorded_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_alumni" RENAME CONSTRAINT "ac_alumni_student_id_fkey" TO "ac_alumni_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_assemblies" RENAME CONSTRAINT "ac_assemblies_mandate_id_fkey" TO "ac_assemblies_mandate_id_ac_mandates_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_assemblies" RENAME CONSTRAINT "ac_assemblies_org_id_fkey" TO "ac_assemblies_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_assemblies" RENAME CONSTRAINT "ac_assemblies_pole_id_fkey" TO "ac_assemblies_pole_id_ac_poles_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_assembly_attendance" RENAME CONSTRAINT "ac_assembly_attendance_assembly_id_fkey" TO "ac_assembly_attendance_assembly_id_ac_assemblies_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_assembly_attendance" RENAME CONSTRAINT "ac_assembly_attendance_membership_id_fkey" TO "ac_assembly_attendance_membership_id_org_memberships_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_assembly_attendance" RENAME CONSTRAINT "ac_assembly_attendance_org_id_fkey" TO "ac_assembly_attendance_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_assembly_attendance" RENAME CONSTRAINT "ac_assembly_attendance_recorded_by_fkey" TO "ac_assembly_attendance_recorded_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_assembly_attendance" RENAME CONSTRAINT "ac_assembly_attendance_represented_by_membership_id_fkey" TO "ac_assembly_attendance_represented_by_membership_id_org_memberships_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_charter_extensions" RENAME CONSTRAINT "ac_charter_extensions_org_id_fkey" TO "ac_charter_extensions_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_charter_reminders" RENAME CONSTRAINT "ac_charter_reminders_charter_id_fkey" TO "ac_charter_reminders_charter_id_ac_charters_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_charter_reminders" RENAME CONSTRAINT "ac_charter_reminders_org_id_fkey" TO "ac_charter_reminders_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_charters" RENAME CONSTRAINT "ac_charters_document_id_fkey" TO "ac_charters_document_id_ac_documents_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_charters" RENAME CONSTRAINT "ac_charters_mandate_id_fkey" TO "ac_charters_mandate_id_ac_mandates_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_charters" RENAME CONSTRAINT "ac_charters_org_id_fkey" TO "ac_charters_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_charters" RENAME CONSTRAINT "ac_charters_superseded_by_fkey" TO "ac_charters_superseded_by_ac_charters_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_charters" RENAME CONSTRAINT "ac_charters_template_id_fkey" TO "ac_charters_template_id_ac_charter_templates_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_document_assemblies" RENAME CONSTRAINT "ac_document_assemblies_assembly_id_fkey" TO "ac_document_assemblies_assembly_id_ac_assemblies_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_document_assemblies" RENAME CONSTRAINT "ac_document_assemblies_document_id_fkey" TO "ac_document_assemblies_document_id_ac_documents_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_document_versions" RENAME CONSTRAINT "ac_document_versions_document_id_fkey" TO "ac_document_versions_document_id_ac_documents_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_documents" RENAME CONSTRAINT "ac_documents_category_id_fkey" TO "ac_documents_category_id_ac_document_categories_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_documents" RENAME CONSTRAINT "ac_documents_copied_from_id_fkey" TO "ac_documents_copied_from_id_ac_documents_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_documents" RENAME CONSTRAINT "ac_documents_mandate_id_fkey" TO "ac_documents_mandate_id_ac_mandates_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_documents" RENAME CONSTRAINT "ac_documents_org_id_fkey" TO "ac_documents_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_mandates" RENAME CONSTRAINT "ac_mandates_org_id_fkey" TO "ac_mandates_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_mandates" RENAME CONSTRAINT "ac_mandates_president_membership_id_fkey" TO "ac_mandates_president_membership_id_org_memberships_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_mandates" RENAME CONSTRAINT "ac_mandates_recorded_by_fkey" TO "ac_mandates_recorded_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_mandates" RENAME CONSTRAINT "ac_mandates_treasurer_membership_id_fkey" TO "ac_mandates_treasurer_membership_id_org_memberships_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_member_roles" RENAME CONSTRAINT "ac_member_roles_created_by_fkey" TO "ac_member_roles_created_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_member_roles" RENAME CONSTRAINT "ac_member_roles_membership_id_fkey" TO "ac_member_roles_membership_id_org_memberships_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_member_roles" RENAME CONSTRAINT "ac_member_roles_org_id_fkey" TO "ac_member_roles_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_member_roles" RENAME CONSTRAINT "ac_member_roles_pole_id_fkey" TO "ac_member_roles_pole_id_ac_poles_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_member_roles" RENAME CONSTRAINT "ac_member_roles_role_id_fkey" TO "ac_member_roles_role_id_ac_roles_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_poles" RENAME CONSTRAINT "ac_poles_org_id_fkey" TO "ac_poles_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_quorum_rules" RENAME CONSTRAINT "ac_quorum_rules_org_id_fkey" TO "ac_quorum_rules_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "ac_roles" RENAME CONSTRAINT "ac_roles_org_id_fkey" TO "ac_roles_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "app_submissions" RENAME CONSTRAINT "app_submissions_org_id_fkey" TO "app_submissions_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "bde_pole_members" RENAME CONSTRAINT "bde_pole_members_pole_id_fkey" TO "bde_pole_members_pole_id_bde_poles_id_fk";
--> statement-breakpoint
ALTER TABLE "bde_pole_members" RENAME CONSTRAINT "bde_pole_members_role_id_fkey" TO "bde_pole_members_role_id_bde_roles_id_fk";
--> statement-breakpoint
ALTER TABLE "bde_pole_members" RENAME CONSTRAINT "bde_pole_members_student_id_fkey" TO "bde_pole_members_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "budget_allocations" RENAME CONSTRAINT "budget_allocations_spending_entity_id_fkey" TO "budget_allocations_spending_entity_id_spending_entities_id_fk";
--> statement-breakpoint
ALTER TABLE "cotisants" RENAME CONSTRAINT "cotisants_recorded_by_fkey" TO "cotisants_recorded_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE "cotisants" RENAME CONSTRAINT "cotisants_student_id_fkey" TO "cotisants_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "cotisation_batches" RENAME CONSTRAINT "cotisation_batches_transaction_id_fkey" TO "cotisation_batches_transaction_id_transactions_id_fk";
--> statement-breakpoint
ALTER TABLE "cotisation_import_rows" RENAME CONSTRAINT "cotisation_import_rows_claimed_by_user_id_fk" TO "cotisation_import_rows_claimed_by_user_id_user_id_fk";
--> statement-breakpoint
ALTER TABLE "cotisation_import_rows" RENAME CONSTRAINT "cotisation_import_rows_cotisant_id_fk" TO "cotisation_import_rows_cotisant_id_cotisants_id_fk";
--> statement-breakpoint
ALTER TABLE "cotisation_import_rows" RENAME CONSTRAINT "cotisation_import_rows_decided_student_id_fk" TO "cotisation_import_rows_decided_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "cotisation_import_rows" RENAME CONSTRAINT "cotisation_import_rows_import_id_fk" TO "cotisation_import_rows_import_id_cotisation_imports_id_fk";
--> statement-breakpoint
ALTER TABLE "cotisation_upgrades" RENAME CONSTRAINT "cotisation_upgrades_cotisant_fk" TO "cotisation_upgrades_cotisant_id_cotisants_id_fk";
--> statement-breakpoint
ALTER TABLE "cotisation_upgrades" RENAME CONSTRAINT "cotisation_upgrades_recorded_by_fk" TO "cotisation_upgrades_recorded_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE "email_verifications" RENAME CONSTRAINT "email_verifications_student_id_fkey" TO "email_verifications_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "event_registrations" RENAME CONSTRAINT "event_registrations_event_id_fkey" TO "event_registrations_event_id_events_id_fk";
--> statement-breakpoint
ALTER TABLE "event_registrations" RENAME CONSTRAINT "event_registrations_student_id_fkey" TO "event_registrations_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "events" RENAME CONSTRAINT "events_owner_org_id_fkey" TO "events_owner_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "events" RENAME CONSTRAINT "events_owner_pole_id_fkey" TO "events_owner_pole_id_bde_poles_id_fk";
--> statement-breakpoint
ALTER TABLE "events" RENAME CONSTRAINT "events_spending_entity_id_fkey" TO "events_spending_entity_id_spending_entities_id_fk";
--> statement-breakpoint
ALTER TABLE "expense_reports" RENAME CONSTRAINT "expense_reports_reimbursement_transaction_id_fkey" TO "expense_reports_reimbursement_transaction_id_transactions_id_fk";
--> statement-breakpoint
ALTER TABLE "expense_reports" RENAME CONSTRAINT "expense_reports_submitted_for_org_id_fkey" TO "expense_reports_submitted_for_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "notification_preferences" RENAME CONSTRAINT "notification_preferences_student_id_fkey" TO "notification_preferences_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "notifications" RENAME CONSTRAINT "notifications_recipient_org_id_fkey" TO "notifications_recipient_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "notifications" RENAME CONSTRAINT "notifications_recipient_student_id_fkey" TO "notifications_recipient_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "org_budget_lines" RENAME CONSTRAINT "org_budget_lines_org_id_fkey" TO "org_budget_lines_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "org_budget_lines" RENAME CONSTRAINT "org_budget_lines_spending_entity_id_fkey" TO "org_budget_lines_spending_entity_id_spending_entities_id_fk";
--> statement-breakpoint
ALTER TABLE "org_categories" RENAME CONSTRAINT "org_categories_category_id_fkey" TO "org_categories_category_id_ac_categories_id_fk";
--> statement-breakpoint
ALTER TABLE "org_categories" RENAME CONSTRAINT "org_categories_org_id_fkey" TO "org_categories_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "org_memberships" RENAME CONSTRAINT "org_memberships_created_by_fkey" TO "org_memberships_created_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE "org_memberships" RENAME CONSTRAINT "org_memberships_org_id_fkey" TO "org_memberships_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "org_memberships" RENAME CONSTRAINT "org_memberships_student_id_fkey" TO "org_memberships_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "org_subscriptions" RENAME CONSTRAINT "org_subscriptions_org_id_fkey" TO "org_subscriptions_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "org_subscriptions" RENAME CONSTRAINT "org_subscriptions_student_id_fkey" TO "org_subscriptions_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "partner_category_links" RENAME CONSTRAINT "partner_category_links_category_id_fkey" TO "partner_category_links_category_id_partner_categories_id_fk";
--> statement-breakpoint
ALTER TABLE "partner_category_links" RENAME CONSTRAINT "partner_category_links_partner_id_fkey" TO "partner_category_links_partner_id_partners_id_fk";
--> statement-breakpoint
ALTER TABLE "permanence_batches" RENAME CONSTRAINT "permanence_batches_session_id_fkey" TO "permanence_batches_session_id_permanence_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "permanence_batches" RENAME CONSTRAINT "permanence_batches_transaction_id_fkey" TO "permanence_batches_transaction_id_transactions_id_fk";
--> statement-breakpoint
ALTER TABLE "permanence_participants" RENAME CONSTRAINT "permanence_participants_event_id_fkey" TO "permanence_participants_event_id_events_id_fk";
--> statement-breakpoint
ALTER TABLE "permanence_participants" RENAME CONSTRAINT "permanence_participants_student_id_fkey" TO "permanence_participants_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "permanence_payments" RENAME CONSTRAINT "permanence_payments_participant_id_fkey" TO "permanence_payments_participant_id_permanence_participants_id_fk";
--> statement-breakpoint
ALTER TABLE "permanence_payments" RENAME CONSTRAINT "permanence_payments_session_id_fkey" TO "permanence_payments_session_id_permanence_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "permanence_sessions" RENAME CONSTRAINT "permanence_sessions_event_id_fkey" TO "permanence_sessions_event_id_events_id_fk";
--> statement-breakpoint
ALTER TABLE "permission_grants" RENAME CONSTRAINT "permission_grants_granted_by_fkey" TO "permission_grants_granted_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE "permission_grants" RENAME CONSTRAINT "permission_grants_user_id_fkey" TO "permission_grants_user_id_user_id_fk";
--> statement-breakpoint
ALTER TABLE "place_category_links" RENAME CONSTRAINT "place_category_links_category_id_fkey" TO "place_category_links_category_id_place_categories_id_fk";
--> statement-breakpoint
ALTER TABLE "place_category_links" RENAME CONSTRAINT "place_category_links_place_id_fkey" TO "place_category_links_place_id_places_id_fk";
--> statement-breakpoint
ALTER TABLE "places" RENAME CONSTRAINT "places_org_id_fkey" TO "places_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "problem_reports" RENAME CONSTRAINT "problem_reports_student_id_fkey" TO "problem_reports_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "push_device_tokens" RENAME CONSTRAINT "push_device_tokens_student_id_fkey" TO "push_device_tokens_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "push_device_tokens" RENAME CONSTRAINT "push_device_tokens_user_id_fkey" TO "push_device_tokens_user_id_user_id_fk";
--> statement-breakpoint
ALTER TABLE "reimbursement_profiles" RENAME CONSTRAINT "reimbursement_profiles_user_id_fkey" TO "reimbursement_profiles_user_id_user_id_fk";
--> statement-breakpoint
ALTER TABLE "spending_entities" RENAME CONSTRAINT "spending_entities_bde_pole_id_fkey" TO "spending_entities_bde_pole_id_bde_poles_id_fk";
--> statement-breakpoint
ALTER TABLE "spending_entities" RENAME CONSTRAINT "spending_entities_parent_org_id_fkey" TO "spending_entities_parent_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "student_duplicate_dismissals" RENAME CONSTRAINT "student_duplicate_dismissals_by_fk" TO "student_duplicate_dismissals_dismissed_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE "student_duplicate_dismissals" RENAME CONSTRAINT "student_duplicate_dismissals_ghost_fk" TO "student_duplicate_dismissals_ghost_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "student_duplicate_dismissals" RENAME CONSTRAINT "student_duplicate_dismissals_kept_fk" TO "student_duplicate_dismissals_kept_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "student_identities" RENAME CONSTRAINT "student_identities_linked_by_fkey" TO "student_identities_linked_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE "student_identities" RENAME CONSTRAINT "student_identities_student_id_fkey" TO "student_identities_student_id_students_id_fk";
--> statement-breakpoint
ALTER TABLE "student_identities" RENAME CONSTRAINT "student_identities_user_id_fkey" TO "student_identities_user_id_user_id_fk";
--> statement-breakpoint
ALTER TABLE "students" RENAME CONSTRAINT "students_created_by_fkey" TO "students_created_by_user_id_fk";
--> statement-breakpoint
ALTER TABLE "students" RENAME CONSTRAINT "students_filiere_id_fkey" TO "students_filiere_id_filieres_id_fk";
--> statement-breakpoint
ALTER TABLE "transactions" RENAME CONSTRAINT "transactions_spending_entity_id_fkey" TO "transactions_spending_entity_id_spending_entities_id_fk";
--> statement-breakpoint
ALTER TABLE "treasury_request_attachments" RENAME CONSTRAINT "treasury_request_attachments_treasury_request_id_fkey" TO "treasury_request_attachments_treasury_request_id_treasury_requests_id_fk";
--> statement-breakpoint
ALTER TABLE "treasury_requests" RENAME CONSTRAINT "treasury_requests_org_id_fkey" TO "treasury_requests_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "treasury_requests" RENAME CONSTRAINT "treasury_requests_spending_entity_id_fkey" TO "treasury_requests_spending_entity_id_spending_entities_id_fk";
--> statement-breakpoint
ALTER TABLE "treasury_requests" RENAME CONSTRAINT "treasury_requests_transaction_id_fkey" TO "treasury_requests_transaction_id_transactions_id_fk";
--> statement-breakpoint
ALTER TABLE "vault_recon_findings" RENAME CONSTRAINT "vault_recon_findings_org_id_fkey" TO "vault_recon_findings_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "vault_recon_findings" RENAME CONSTRAINT "vault_recon_findings_run_id_fkey" TO "vault_recon_findings_run_id_vault_recon_runs_id_fk";
--> statement-breakpoint
ALTER TABLE "bde_poles" DROP CONSTRAINT "bde_poles_slug_key";
