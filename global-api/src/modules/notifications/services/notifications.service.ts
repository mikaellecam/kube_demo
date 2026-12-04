import { ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import {
  notifications,
  type NewNotification,
  type Notification,
} from "../entities/notification.schema";
import {
  AuthGroup,
  GrantLevel,
  effectiveOrgId,
  userHasGrant,
  type AuthenticatedUser,
} from "@common/auth/types";
import { StudentsService } from "@modules/students/services/students.service";

const RECENT_LIMIT = 50;

type NotificationAudience = NonNullable<Notification["audience"]>;

export interface NotificationFeed {
  items: Notification[];
  unreadCount: number;
}

/**
 * In-DB notification feed (no push). Moderation + event lifecycle events are
 * turned into rows by listeners; this service reads them, scoped to the caller:
 * an A&C account sees its own org's feed, a student sees their own feed (e.g.
 * shotgun results), BDI / grant-holding staff see the validator audience feeds.
 */
@Injectable()
export class NotificationsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly students: StudentsService,
  ) {}

  async create(input: NewNotification): Promise<Notification> {
    const [row] = await this.db.insert(notifications).values(input).returning();
    return row;
  }

  /** Bulk-insert rows (manual broadcasts) — chunked to keep statements bounded. */
  async createMany(inputs: NewNotification[]): Promise<number> {
    if (inputs.length === 0) return 0;
    const CHUNK = 1000;
    let inserted = 0;
    for (let i = 0; i < inputs.length; i += CHUNK) {
      const slice = inputs.slice(i, i + CHUNK);
      await this.db.insert(notifications).values(slice);
      inserted += slice.length;
    }
    return inserted;
  }

  /**
   * SQL condition for what `user` may see, or null if nothing. `studentId` is
   * the caller's resolved student row (for the STUDENTS group), pre-fetched by
   * the caller since resolution is async.
   */
  private scope(user: AuthenticatedUser, studentId: string | null): SQL | null {
    if (user.group === AuthGroup.STUDENTS) {
      return studentId ? eq(notifications.recipientStudentId, studentId) : null;
    }
    if (user.group === AuthGroup.AC_ACCOUNT) {
      const org = effectiveOrgId(user);
      return org ? eq(notifications.recipientOrgId, org) : null;
    }
    // BDI (grant bypass) or staff see the audience feeds they hold a grant for.
    const audiences: NotificationAudience[] = [];
    // APP_VALIDATORS carries "nouveau contenu à valider", which is now mostly the
    // A&C fiche queue. The pôle A&C reviews it holding only `assos-clubs`, so
    // gating on `application` alone would leave them with a permanently silent
    // bell for the one queue they own.
    if (
      userHasGrant(user, "application", GrantLevel.READ) ||
      userHasGrant(user, "assos-clubs", GrantLevel.READ)
    ) {
      audiences.push("APP_VALIDATORS");
    }
    if (userHasGrant(user, "events", GrantLevel.READ)) audiences.push("EVENT_VALIDATORS");
    // WRITE, not READ: the treasury queue is only actionable by whoever can
    // approve, so a read-only treasury viewer gets no "to decide" feed.
    if (userHasGrant(user, "treasury", GrantLevel.WRITE)) audiences.push("TREASURY_VALIDATORS");
    // WRITE for the same reason as the treasury queue: a charter awaiting review
    // is only actionable by whoever can accept or refuse it, and accepting one
    // decides whether an association may write to the platform at all.
    if (userHasGrant(user, "assos-clubs", GrantLevel.WRITE)) audiences.push("CHARTER_VALIDATORS");
    if (audiences.length === 0) return null;
    return inArray(notifications.audience, audiences);
  }

  /** Resolve the caller's student row id (only meaningful for the STUDENTS group). */
  private async resolveStudentId(user: AuthenticatedUser): Promise<string | null> {
    if (user.group !== AuthGroup.STUDENTS) return null;
    return this.students.findIdByAuthUser(user.sub);
  }

  async listForUser(user: AuthenticatedUser): Promise<NotificationFeed> {
    const scope = this.scope(user, await this.resolveStudentId(user));
    if (!scope) return { items: [], unreadCount: 0 };
    const visible = and(scope, isNull(notifications.deletedAt));
    const [items, unreadRows] = await Promise.all([
      this.db
        .select()
        .from(notifications)
        .where(visible)
        .orderBy(desc(notifications.createdAt))
        .limit(RECENT_LIMIT),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(notifications)
        .where(and(visible, isNull(notifications.readAt))),
    ]);
    return { items, unreadCount: unreadRows[0]?.count ?? 0 };
  }

  async markRead(id: string, user: AuthenticatedUser): Promise<{ ok: true }> {
    const scope = this.scope(user, await this.resolveStudentId(user));
    if (!scope) throw new ForbiddenException("Aucune notification accessible");
    const [row] = await this.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.id, id), scope, isNull(notifications.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Notification introuvable");
    if (!row.readAt) {
      await this.db
        .update(notifications)
        .set({ readAt: new Date(), updatedAt: new Date() })
        .where(eq(notifications.id, id));
    }
    return { ok: true };
  }
}
