/**
 * Central schema re-export file.
 * drizzle-kit reads this file to discover all tables for migration generation.
 *
 * RULE: Every new Drizzle schema must be re-exported here.
 * Organize exports by domain.
 */

// ─── Shared Domain ───────────────────────────────────────────
export * from "@modules/organizations/entities/organization.schema";
export * from "@modules/organizations/entities/spending-entity.schema";
export * from "@modules/organizations/entities/ac-category.schema";
export * from "@modules/organizations/entities/org-category.schema";
export * from "@modules/organizations/entities/ac-mandate.schema";

// ─── Treasury Domain ─────────────────────────────────────────
export * from "@modules/treasury/transactions/entities/transaction.schema";
export * from "@modules/treasury/bank-entries/entities/bank-entry.schema";
export * from "@modules/treasury/cash/entities/cash.schema";
export * from "@modules/treasury/expense-reports/entities/expense-report.schema";
export * from "@modules/treasury/budgets/entities/budget-allocation.schema";
export * from "@modules/treasury/budgets/entities/org-budget-line.schema";
export * from "@modules/treasury/requests/entities/treasury-request.schema";
export * from "@modules/treasury/requests/entities/treasury-request-attachment.schema";
export * from "@modules/treasury/notes/entities/treasury-note.schema";

// ─── Permissions (V0) ────────────────────────────────────────
export * from "@modules/permissions/entities/permission-grant.schema";

// ─── People ──────────────────────────────────────────────────
export * from "@modules/students/entities/student.schema";
export * from "@modules/students/entities/student-identity.schema";
export * from "@modules/students/entities/email-verification.schema";
export * from "@modules/memberships/entities/org-membership.schema";
export * from "@modules/ac-structure/entities/ac-role.schema";
export * from "@modules/ac-structure/entities/ac-pole.schema";
export * from "@modules/ac-structure/entities/ac-member-role.schema";
export * from "@modules/ac-structure/entities/ac-alumni.schema";
export * from "@modules/ac-access/entities/ac-access.schema";
export * from "@modules/cotisants/entities/cotisant.schema";
export * from "@modules/cotisants/entities/cotisation-upgrade.schema";
export * from "@modules/cotisants/entities/cotisation-renewal.schema";
export * from "@modules/reimbursement-profiles/entities/reimbursement-profile.schema";
export * from "@modules/settings/entities/app-settings.schema";
export * from "@modules/settings/entities/legal-document.schema";

// ─── École ───────────────────────────────────────────────────
export * from "@modules/ecole/filieres/entities/filiere.schema";

// ─── BDE ─────────────────────────────────────────────────────
export * from "@modules/bde/entities/bde-pole.schema";
export * from "@modules/bde/entities/bde-role.schema";
export * from "@modules/bde/entities/bde-pole-member.schema";

// ─── Audit (shared) ──────────────────────────────────────────
export * from "@common/audit/audit-log.schema";

// ─── Account (lifecycle / deletion) ──────────────────────────
export * from "@modules/account/entities/account-deletion.schema";

// ─── Auth ────────────────────────────────────────────────────
// Owned by the better-auth integration. Tables use better-auth's native
// naming (camelCase columns, singular table names) — see entity files.
export * from "@common/auth/entities/user.schema";
export * from "@common/auth/entities/session.schema";
export * from "@common/auth/entities/account.schema";
export * from "@common/auth/entities/verification.schema";

// ─── Application ─────────────────────────────────────────────
export * from "@modules/application/signalement/entities/problem-report.schema";
export * from "@modules/application/content/entities/app-submission.schema";
export * from "@modules/application/info-content/entities/info-content-item.schema";
export * from "@modules/application/contacts/entities/contact-category.schema";
export * from "@modules/application/contacts/entities/contact-entry.schema";
export * from "@modules/application/feed/entities/feed-post.schema";
export * from "@modules/application/menu/entities/app-menu-item.schema";
export * from "@modules/application/partners/entities/partner-category.schema";
export * from "@modules/application/partners/entities/partner.schema";
export * from "@modules/application/partners/entities/partner-category-link.schema";

// ─── Notifications ───────────────────────────────────────────
export * from "@modules/notifications/entities/notification.schema";

// ─── Events ──────────────────────────────────────────────────
export * from "@modules/events/entities/event.schema";
export * from "@modules/events/entities/event-project.schema";
export * from "@modules/events/entities/event-project-task.schema";
export * from "@modules/events/entities/event-project-document.schema";
export * from "@modules/events/entities/event-document-template.schema";
export * from "@modules/events/entities/event-checklist.schema";
export * from "@modules/events/entities/event-project-block.schema";
export * from "@modules/events/entities/event-project-shift.schema";
export * from "@modules/events/entities/event-vendor.schema";
export * from "@modules/events/entities/event-project-budget.schema";
export * from "@modules/events/entities/event-registration.schema";
export * from "@modules/events/entities/event-check-in.schema";

// ─── Push ────────────────────────────────────────────────────
export * from "@modules/push/entities/push-device-token.schema";
export * from "@modules/push/entities/notification-campaign.schema";

// ─── Subscriptions ───────────────────────────────────────────
export * from "@modules/subscriptions/entities/org-subscription.schema";
export * from "@modules/subscriptions/entities/notification-preference.schema";

// ─── Carte (campus map) ──────────────────────────────────────
export * from "@modules/carte/entities/place-category.schema";
export * from "@modules/carte/entities/place.schema";
export * from "@modules/carte/entities/place-category-link.schema";
export * from "@modules/carte/entities/campus-building.schema";
export * from "@modules/treasury/transactions/entities/cotisation-batch.schema";

// ─── TD groups (TEMPORARY, rentrée) ──────────────────────────

// ─── A&C Documents ───────────────────────────────────────────
export * from "@modules/documents/entities/ac-document-category.schema";
export * from "@modules/documents/entities/ac-assembly.schema";
export * from "@modules/documents/entities/ac-document.schema";
export * from "@modules/documents/entities/ac-document-version.schema";
export * from "@modules/documents/entities/ac-document-assembly.schema";
export * from "@modules/documents/entities/ac-assembly-attendance.schema";
export * from "@modules/documents/entities/ac-quorum-rule.schema";
export * from "@modules/documents/entities/ac-charter-template.schema";
export * from "@modules/documents/entities/ac-charter.schema";
export * from "@modules/documents/entities/ac-charter-extension.schema";
export * from "@modules/documents/entities/ac-charter-reminder.schema";

// ─── Cotisation import (rentrée paper sheet) ─────────────────
export * from "@modules/cotisants/entities/cotisation-import.schema";
export * from "@modules/cotisants/entities/cotisation-import-row.schema";
export * from "@modules/students/entities/student-duplicate-dismissal.schema";

// ─── Permanences (encaissements événements) ──────────────────
export * from "@modules/permanences/entities/permanence.schema";
export * from "@modules/treasury/transactions/entities/permanence-batch.schema";

// ─── Coffres Vaultwarden (rapprochement) ─────────────────────
export * from "@modules/vault/entities/vault-recon.schema";

// ─── Colocs (GENERAL-140) ────────────────────────────────────
export * from "@modules/application/colocs/entities/coloc.schema";
export * from "@modules/application/colocs/entities/coloc-offer.schema";
export * from "@modules/application/colocs/entities/coloc-transfer.schema";

// ─── Inventory (GENERAL-117) ─────────────────────────────────
export * from "@modules/inventory/entities/inventory.schema";
