import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { eventCheckIns } from "../entities/event-check-in.schema";

export interface CheckInResult {
  /** True on the first scan; false when the student was already checked in. */
  firstCheckIn: boolean;
  checkedInAt: Date;
  /** better-auth user id of the staffer who first checked the student in. */
  checkedInBy: string;
}

export interface EventCheckInRow {
  studentId: string;
  checkedInAt: Date;
  checkedInBy: string;
}

/**
 * Owns `event_check_ins`. Records attendance for the member-card event scanner.
 */
@Injectable()
export class EventCheckInsService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /**
   * Idempotent check-in. The first scan inserts a row; a repeat scan hits the
   * `(event, student)` unique index, does nothing, and returns the original
   * check-in so the scanner can show "already scanned at HH:MM".
   */
  async record(eventId: string, studentId: string, byUserId: string): Promise<CheckInResult> {
    const [inserted] = await this.db
      .insert(eventCheckIns)
      .values({ eventId, studentId, checkedInBy: byUserId })
      .onConflictDoNothing()
      .returning();
    if (inserted) {
      return {
        firstCheckIn: true,
        checkedInAt: inserted.checkedInAt,
        checkedInBy: inserted.checkedInBy,
      };
    }
    const [existing] = await this.db
      .select({ checkedInAt: eventCheckIns.checkedInAt, checkedInBy: eventCheckIns.checkedInBy })
      .from(eventCheckIns)
      .where(
        and(
          eq(eventCheckIns.eventId, eventId),
          eq(eventCheckIns.studentId, studentId),
          isNull(eventCheckIns.deletedAt),
        ),
      )
      .limit(1);
    return {
      firstCheckIn: false,
      checkedInAt: existing.checkedInAt,
      checkedInBy: existing.checkedInBy,
    };
  }

  /** Attendance roster for an event (for a future dashboard view). */
  async listForEvent(eventId: string): Promise<EventCheckInRow[]> {
    return this.db
      .select({
        studentId: eventCheckIns.studentId,
        checkedInAt: eventCheckIns.checkedInAt,
        checkedInBy: eventCheckIns.checkedInBy,
      })
      .from(eventCheckIns)
      .where(and(eq(eventCheckIns.eventId, eventId), isNull(eventCheckIns.deletedAt)))
      .orderBy(asc(eventCheckIns.checkedInAt));
  }
}
