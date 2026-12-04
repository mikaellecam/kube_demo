import { Inject, Injectable } from "@nestjs/common";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import {
  notificationCategoryEnum,
  notificationPreferences,
} from "../entities/notification-preference.schema";

export type NotificationCategory = (typeof notificationCategoryEnum.enumValues)[number];

/** Every category is ON unless the student stored an explicit `enabled = false`. */
const DEFAULTS: Record<NotificationCategory, boolean> = {
  BDE_ANNOUNCEMENTS: true,
  SHOTGUNS: true,
};

/**
 * Owns `notification_preferences` — the global notification-category toggles.
 * Absence of a row = the category default (ON). These gate PUSH delivery only;
 * the in-app notification feed records notifications regardless.
 */
@Injectable()
export class NotificationPreferencesService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /** Effective flags = defaults overlaid with the student's stored rows. */
  async getPreferences(studentId: string): Promise<Record<NotificationCategory, boolean>> {
    const rows = await this.db
      .select({
        category: notificationPreferences.category,
        enabled: notificationPreferences.enabled,
      })
      .from(notificationPreferences)
      .where(
        and(
          eq(notificationPreferences.studentId, studentId),
          isNull(notificationPreferences.deletedAt),
        ),
      );
    const result = { ...DEFAULTS };
    for (const r of rows) result[r.category] = r.enabled;
    return result;
  }

  /** Set one category toggle (upsert). */
  async setPreference(
    studentId: string,
    category: NotificationCategory,
    enabled: boolean,
  ): Promise<void> {
    const now = new Date();
    await this.db
      .insert(notificationPreferences)
      .values({ studentId, category, enabled })
      .onConflictDoUpdate({
        target: [notificationPreferences.studentId, notificationPreferences.category],
        set: { enabled, deletedAt: null, updatedAt: now },
      });
  }

  /**
   * Subset of `studentIds` whose PUSH for `category` is enabled (default ON) —
   * i.e. everyone except those who stored an explicit mute. Used to gate push
   * delivery; the in-app feed is unaffected.
   */
  async filterPushable(studentIds: string[], category: NotificationCategory): Promise<string[]> {
    if (studentIds.length === 0) return [];
    const muted = await this.db
      .select({ studentId: notificationPreferences.studentId })
      .from(notificationPreferences)
      .where(
        and(
          inArray(notificationPreferences.studentId, studentIds),
          eq(notificationPreferences.category, category),
          eq(notificationPreferences.enabled, false),
          isNull(notificationPreferences.deletedAt),
        ),
      );
    const mutedSet = new Set(muted.map((r) => r.studentId));
    return studentIds.filter((id) => !mutedSet.has(id));
  }
}
