import { Inject, Injectable } from "@nestjs/common";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { pushDeviceTokens } from "../entities/push-device-token.schema";
import { StudentsService } from "@modules/students/services/students.service";

type Platform = "IOS" | "ANDROID";

/** Owns `push_device_tokens`: register/refresh, prune (disable), remove (logout). */
@Injectable()
export class PushDevicesService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly students: StudentsService,
  ) {}

  /**
   * Upsert on `token` — bump lastSeenAt + clear disabled/deleted.
   *
   * The conflict clause is scoped to the caller's own row. `token` is the unique
   * key, so without that scope re-registering someone else's Expo token silently
   * transferred ownership of it: the victim's device stopped receiving its own
   * notifications and started receiving the attacker's. There is no route that
   * discloses another device's token, which is what kept this theoretical — but
   * the check costs nothing and the table is keyed on a value the client sends.
   *
   * A token already owned by a different user is left untouched rather than
   * rejected: a genuine device re-registering is a routine, idempotent call, and
   * failing it loudly would break the client for a condition it cannot fix.
   *
   * The scope is "same login OR same person", not just "same login". One human
   * now holds several logins, and signing into the same phone with the other one
   * used to fall through the conflict clause and no-op — leaving the row pointing
   * at the previous `userId` for ever, so a later logout could not unregister it.
   * Matching on the resolved person fixes that without weakening the check: a
   * genuinely different human still matches neither arm and is still left alone.
   */
  async register(input: {
    userId: string;
    email: string;
    token: string;
    platform: Platform;
  }): Promise<void> {
    const studentId = await this.students.findIdByAuthUser(input.userId);
    const now = new Date();
    await this.db
      .insert(pushDeviceTokens)
      .values({
        userId: input.userId,
        studentId: studentId ?? null,
        token: input.token,
        platform: input.platform,
      })
      .onConflictDoUpdate({
        target: pushDeviceTokens.token,
        set: {
          // Ownership follows the login that most recently proved it holds the
          // device, so logout can unregister it.
          userId: input.userId,
          studentId: studentId ?? null,
          platform: input.platform,
          lastSeenAt: now,
          disabledAt: null,
          deletedAt: null,
          updatedAt: now,
        },
        where: studentId
          ? or(eq(pushDeviceTokens.userId, input.userId), eq(pushDeviceTokens.studentId, studentId))
          : eq(pushDeviceTokens.userId, input.userId),
      });
  }

  /** Stale token reported by Expo (`DeviceNotRegistered`) — stop sending to it. */
  async disableToken(token: string): Promise<void> {
    await this.db
      .update(pushDeviceTokens)
      .set({ disabledAt: new Date(), updatedAt: new Date() })
      .where(eq(pushDeviceTokens.token, token));
  }

  /**
   * Explicit logout — soft-delete the row.
   *
   * Scoped to the caller: the token arrives in the request body, so keying the
   * update on it alone let any student silence another student's device
   * indefinitely (shotgun results, feed posts, BDE announcements) by looping this
   * call. The client only re-registers on a cold start.
   */
  async removeToken(token: string, userId: string): Promise<void> {
    await this.db
      .update(pushDeviceTokens)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(pushDeviceTokens.token, token), eq(pushDeviceTokens.userId, userId)));
  }

  /** Active (not disabled, not deleted) Expo tokens for a set of students. */
  async getActiveTokensForStudents(studentIds: string[]): Promise<string[]> {
    if (studentIds.length === 0) return [];
    const rows = await this.db
      .select({ token: pushDeviceTokens.token })
      .from(pushDeviceTokens)
      .where(
        and(
          inArray(pushDeviceTokens.studentId, studentIds),
          isNull(pushDeviceTokens.disabledAt),
          isNull(pushDeviceTokens.deletedAt),
        ),
      );
    return [...new Set(rows.map((r) => r.token))];
  }
}
