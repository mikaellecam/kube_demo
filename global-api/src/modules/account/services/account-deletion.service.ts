import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, desc, eq, isNotNull, isNull, ne, or } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { user } from "@common/auth/entities/user.schema";
import { account } from "@common/auth/entities/account.schema";
import { students } from "@modules/students/entities/student.schema";
import { studentIdentities } from "@modules/students/entities/student-identity.schema";
import { orgMemberships } from "@modules/memberships/entities/org-membership.schema";
import { bdePoleMembers } from "@modules/bde/entities/bde-pole-member.schema";
import { acAlumni } from "@modules/ac-structure/entities/ac-alumni.schema";
import { acAccess } from "@modules/ac-access/entities/ac-access.schema";
import { eventRegistrations } from "@modules/events/entities/event-registration.schema";
import { orgSubscriptions } from "@modules/subscriptions/entities/org-subscription.schema";
import { notificationPreferences } from "@modules/subscriptions/entities/notification-preference.schema";
import { notifications } from "@modules/notifications/entities/notification.schema";
import { problemReports } from "@modules/application/signalement/entities/problem-report.schema";
import { reimbursementProfiles } from "@modules/reimbursement-profiles/entities/reimbursement-profile.schema";
import { colocRevisions, colocs } from "@modules/application/colocs/entities/coloc.schema";
import { colocTransfers } from "@modules/application/colocs/entities/coloc-transfer.schema";
import { accountDeletions, type AccountDeletion } from "../entities/account-deletion.schema";
import { type AccountDeletionDto, type DeletionStatus } from "../dto/account-deletions.dto";

/**
 * Self-service account deletion — "anonymise & purge", not hard-delete.
 *
 * A full hard-delete is impossible here: (1) `cotisants`/`event_registrations`/
 * `event_check_ins` FK `students` with `onDelete: restrict` (accounting/attendance
 * retention), and (2) the identity is owned by Authentik, which this backend has no
 * admin API to touch. So we: capture the Authentik subject for manual upstream
 * deletion, purge the caller's OWNED personal data, ANONYMISE records kept for
 * retention (the `students` profile), and delete the local `user` mirror — whose FK
 * cascade erases `account` (OIDC tokens/subject), all `session`s (logs them out),
 * `permission_grants`, `push_device_tokens`, and `reimbursement_profiles` (their IBAN).
 *
 * This is the one deliberate cross-domain write path (it reaches across module
 * tables in a single transaction for atomicity) — GDPR erasure is inherently
 * cross-cutting.
 *
 * ⚠️ THIS IS NOT YET FULL GDPR ERASURE. Deferred / still holding personal data:
 *   - Treasury `expense_reports` (NDF): claimant name/address + encrypted `iban`.
 *   - On-disk files: reimbursement-order PDFs (`reimbursement_orders.pdfPath`) and
 *     NDF attachments (`expense_report_attachments.filePath`).
 *   - `audit_logs.changes` jsonb may contain name/email snapshots (merge records).
 *   These are retained accounting/audit records and must be scrubbed in a v2 (or
 *   handled manually alongside the Authentik deletion).
 */
@Injectable()
export class AccountDeletionService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /**
   * Anonymise + purge the account of the given better-auth user id. Idempotent-ish
   * (a second call finds no user/active student and is a no-op past the record).
   *
   * Two outcomes, decided by how many logins the person has left:
   *  - UNLINK — they sign in another way too, so only this login goes (the auth
   *    mirror and everything cascading off it). The person is untouched.
   *  - ERASE — this was their last login, so the profile is anonymised and
   *    archived and their memberships/registrations/opt-ins are soft-deleted.
   *
   * Either way an `account_deletions` row is written, because the manual
   * Authentik erasure that follows is per account, not per person.
   */
  async deleteAccount(userId: string): Promise<void> {
    // Capture the handles for the manual upstream deletion BEFORE deleting — both
    // the `account` and `user` rows cascade away with the user.
    //
    // The email is the one that matters in practice: the providers run with
    // `sub_mode: hashed_user_id`, so `authentikSubject` is a per-provider hash
    // that cannot be searched in Authentik. The subject is still recorded, since
    // it is the exact value in the token if the mode is ever changed.
    const [acct] = await this.db
      .select({ sub: account.accountId })
      .from(account)
      .where(and(eq(account.userId, userId), eq(account.providerId, "authentik")))
      .limit(1);
    const authentikSubject = acct?.sub ?? null;

    const [usr] = await this.db
      .select({ email: user.email })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    const email = usr?.email ?? null;

    const [stu] = await this.db
      .select({ id: students.id })
      .from(studentIdentities)
      .innerJoin(students, eq(students.id, studentIdentities.studentId))
      .where(
        and(
          eq(studentIdentities.userId, userId),
          isNull(studentIdentities.revokedAt),
          isNull(students.archivedAt),
        ),
      )
      .limit(1);
    const studentId = stu?.id ?? null;

    // Does this person still sign in some other way?
    //
    // "Delete my account" deletes ONE LOGIN. A person may hold several — a
    // student address on mobile, a BDE address on the dashboard — and erasing
    // the shared profile because one of them went away would silently destroy
    // an account still in daily use: memberships archived, registrations and
    // subscriptions soft-deleted, the profile tombstoned. So the person is only
    // erased when the login being removed is their LAST one.
    //
    // Note the identity row itself needs no explicit revoke: it FKs `user` with
    // ON DELETE CASCADE, so deleting the auth mirror below removes it outright.
    const [otherIdentity] = studentId
      ? await this.db
          .select({ id: studentIdentities.id })
          .from(studentIdentities)
          .where(
            and(
              eq(studentIdentities.studentId, studentId),
              isNull(studentIdentities.revokedAt),
              ne(studentIdentities.userId, userId),
            ),
          )
          .limit(1)
      : [];
    const erasePerson = studentId !== null && !otherIdentity;

    const now = new Date();

    await this.db.transaction(async (tx) => {
      await tx.insert(accountDeletions).values({ userId, studentId, authentikSubject, email });

      if (studentId && erasePerson) {
        // Anonymise the profile (PII scrub); keep the row — it's referenced by
        // retained records (cotisants, check-ins). NOT-NULL name columns get a
        // tombstone. Null `userId` + archive so a future login re-claims cleanly.
        await tx
          .update(students)
          .set({
            firstName: "Compte",
            lastName: "supprimé",
            normalizedFullName: "compte|supprime",
            schoolEmail: null,
            bdeEmail: null,
            phone: null,
            emergencyContactPhone: null,
            emergencyContactRelation: null,
            birthDate: null,
            matricule: null,
            notes: null,
            promotion: null,
            archivedAt: now,
            updatedAt: now,
          })
          .where(eq(students.id, studentId));

        // Roster + team memberships → archived / soft-deleted.
        await tx
          .update(orgMemberships)
          .set({ archivedAt: now, updatedAt: now })
          .where(and(eq(orgMemberships.studentId, studentId), isNull(orgMemberships.archivedAt)));
        await tx
          .update(bdePoleMembers)
          .set({ deletedAt: now, updatedAt: now })
          .where(and(eq(bdePoleMembers.studentId, studentId), isNull(bdePoleMembers.deletedAt)));
        // The alumni list is the third place a person's name sits on an org's
        // page, and `note` is free text ABOUT them. Missing it would leave a
        // deleted account listed as a former member of a club, note included.
        await tx
          .update(acAlumni)
          .set({ deletedAt: now, updatedAt: now, note: null })
          .where(and(eq(acAlumni.studentId, studentId), isNull(acAlumni.deletedAt)));
        // A&C dashboard access. The revoked identities already make it inert;
        // revoking the rows too keeps the org's "Accès au dashboard" list honest.
        await tx
          .update(acAccess)
          .set({ revokedAt: now })
          .where(and(eq(acAccess.studentId, studentId), isNull(acAccess.revokedAt)));

        // Owned registrations + opt-ins + addressed notifications → soft-deleted.
        await tx
          .update(eventRegistrations)
          .set({ deletedAt: now, updatedAt: now })
          .where(
            and(eq(eventRegistrations.studentId, studentId), isNull(eventRegistrations.deletedAt)),
          );
        await tx
          .update(orgSubscriptions)
          .set({ deletedAt: now, updatedAt: now })
          .where(
            and(eq(orgSubscriptions.studentId, studentId), isNull(orgSubscriptions.deletedAt)),
          );
        await tx
          .update(notificationPreferences)
          .set({ deletedAt: now, updatedAt: now })
          .where(
            and(
              eq(notificationPreferences.studentId, studentId),
              isNull(notificationPreferences.deletedAt),
            ),
          );
        await tx
          .update(notifications)
          .set({ deletedAt: now, updatedAt: now })
          .where(
            and(eq(notifications.recipientStudentId, studentId), isNull(notifications.deletedAt)),
          );

        // Their coloc goes with them unless they transferred it first (the app
        // warns before deleting), and so does a request still in the queue.
        await tx
          .update(colocs)
          .set({ deletedAt: now, updatedAt: now })
          .where(and(eq(colocs.ownerStudentId, studentId), isNull(colocs.deletedAt)));
        await tx
          .update(colocRevisions)
          .set({ deletedAt: now, updatedAt: now })
          .where(
            and(
              eq(colocRevisions.studentId, studentId),
              eq(colocRevisions.status, "PENDING"),
              isNull(colocRevisions.deletedAt),
            ),
          );
        // A transfer they sent or were sent can no longer be answered.
        await tx
          .update(colocTransfers)
          .set({ status: "CANCELLED", decidedAt: now, updatedAt: now })
          .where(
            and(
              eq(colocTransfers.status, "PENDING"),
              or(
                eq(colocTransfers.fromStudentId, studentId),
                eq(colocTransfers.toStudentId, studentId),
              ),
            ),
          );
      }

      // Sever their problem-report links (keep the ticket for the BDE, drop the person).
      await tx
        .update(problemReports)
        .set({ studentId: null, reportedBy: null, updatedAt: now })
        .where(eq(problemReports.reportedBy, userId));

      // Explicit for clarity (also covered by the user cascade): their saved IBAN.
      await tx.delete(reimbursementProfiles).where(eq(reimbursementProfiles.userId, userId));

      // Delete the auth mirror → cascades account (OIDC tokens/subject), all
      // sessions (logs out everywhere), permission_grants, push tokens.
      await tx.delete(user).where(eq(user.id, userId));
    });
  }

  // ── admin (BDI): the manual-Authentik-deletion follow-up queue ───────────────

  private toDto(row: AccountDeletion): AccountDeletionDto {
    return {
      id: row.id,
      userId: row.userId,
      studentId: row.studentId,
      authentikSubject: row.authentikSubject,
      email: row.email,
      requestedAt: row.requestedAt.toISOString(),
      authentikDeletedAt: row.authentikDeletedAt?.toISOString() ?? null,
    };
  }

  /** Deletion records, newest first. PENDING = not yet deleted in Authentik. */
  async listDeletions(status: DeletionStatus): Promise<AccountDeletionDto[]> {
    const cond =
      status === "PENDING"
        ? isNull(accountDeletions.authentikDeletedAt)
        : status === "DONE"
          ? isNotNull(accountDeletions.authentikDeletedAt)
          : undefined;
    const rows = await this.db
      .select()
      .from(accountDeletions)
      .where(cond)
      .orderBy(desc(accountDeletions.requestedAt));
    return rows.map((r) => this.toDto(r));
  }

  /** Mark a record as handled once the admin has deleted the Authentik identity. */
  async markAuthentikDeleted(id: string): Promise<AccountDeletionDto> {
    const [updated] = await this.db
      .update(accountDeletions)
      .set({ authentikDeletedAt: new Date() })
      .where(eq(accountDeletions.id, id))
      .returning();
    if (!updated) throw new NotFoundException("Demande de suppression introuvable");
    return this.toDto(updated);
  }
}
