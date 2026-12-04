import { Inject, Injectable } from "@nestjs/common";
import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { orgSubscriptions } from "../entities/org-subscription.schema";

/**
 * Owns `org_subscriptions` — a student's opt-in follows of A&C orgs. A live row
 * means subscribed; unsubscribe soft-deletes and re-subscribe restores the same
 * row (unique studentId+orgId, upserted). Subscribable-org validation lives in
 * the controller (against the A&C directory); this service is pure persistence.
 */
@Injectable()
export class SubscriptionsService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /** A student's currently-followed org ids (for the settings/onboarding UI). */
  async listOrgIdsForStudent(studentId: string): Promise<string[]> {
    const rows = await this.db
      .select({ orgId: orgSubscriptions.orgId })
      .from(orgSubscriptions)
      .where(and(eq(orgSubscriptions.studentId, studentId), isNull(orgSubscriptions.deletedAt)));
    return rows.map((r) => r.orgId);
  }

  /** Student ids subscribed to an org — the EVENT_APPROVED fan-out audience. */
  async listSubscriberStudentIds(orgId: string): Promise<string[]> {
    const rows = await this.db
      .select({ studentId: orgSubscriptions.studentId })
      .from(orgSubscriptions)
      .where(and(eq(orgSubscriptions.orgId, orgId), isNull(orgSubscriptions.deletedAt)));
    return [...new Set(rows.map((r) => r.studentId))];
  }

  /** Subscribe (idempotent) — insert, or restore a previously soft-deleted row. */
  /**
   * Subscriber count per org, batched. `listSubscriberStudentIds` is per-org and
   * returns ids: never loop it just to call `.length`.
   */
  async countByOrg(orgIds: string[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (orgIds.length === 0) return map;
    const rows = await this.db
      .select({ orgId: orgSubscriptions.orgId, total: sql<number>`count(*)::int` })
      .from(orgSubscriptions)
      .where(and(inArray(orgSubscriptions.orgId, orgIds), isNull(orgSubscriptions.deletedAt)))
      .groupBy(orgSubscriptions.orgId);
    for (const row of rows) map.set(row.orgId, row.total);
    return map;
  }

  async subscribe(studentId: string, orgId: string): Promise<void> {
    const now = new Date();
    await this.db
      .insert(orgSubscriptions)
      .values({ studentId, orgId })
      .onConflictDoUpdate({
        target: [orgSubscriptions.studentId, orgSubscriptions.orgId],
        set: { deletedAt: null, updatedAt: now },
      });
  }

  /** Unsubscribe (idempotent) — soft-delete the row. */
  async unsubscribe(studentId: string, orgId: string): Promise<void> {
    const now = new Date();
    await this.db
      .update(orgSubscriptions)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(orgSubscriptions.studentId, studentId), eq(orgSubscriptions.orgId, orgId)));
  }

  /**
   * Replace a student's full subscription set (onboarding "save all picks"):
   * soft-delete the deselected, upsert/restore the selected. `orgIds` is assumed
   * pre-validated against the subscribable directory by the caller.
   */
  async setSubscriptions(studentId: string, orgIds: string[]): Promise<void> {
    const unique = [...new Set(orgIds)];
    const now = new Date();
    await this.db.transaction(async (tx) => {
      await tx
        .update(orgSubscriptions)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(orgSubscriptions.studentId, studentId),
            isNull(orgSubscriptions.deletedAt),
            unique.length ? notInArray(orgSubscriptions.orgId, unique) : undefined,
          ),
        );
      if (unique.length) {
        await tx
          .insert(orgSubscriptions)
          .values(unique.map((orgId) => ({ studentId, orgId })))
          .onConflictDoUpdate({
            target: [orgSubscriptions.studentId, orgSubscriptions.orgId],
            set: { deletedAt: null, updatedAt: now },
          });
      }
    });
  }
}
