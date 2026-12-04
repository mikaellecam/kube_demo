import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import type { AuthenticatedUser } from "@common/auth/types";
import { events } from "../entities/event.schema";
import { eventCheckIns } from "../entities/event-check-in.schema";
import type { EventRegistrationStatus } from "../entities/event-registration.schema";
import { eventProjectTasks, type EventTaskStatus } from "../entities/event-project-task.schema";
import { EventProjectsService } from "./event-projects.service";
import { RegistrationsService } from "./registrations.service";
import { EventProjectBudgetService, type ProjectBudget } from "./event-project-budget.service";

export interface ProjectBilan {
  /** Each live app event of the project: counts only, the roster keeps its own rules. */
  appEvents: {
    id: string;
    title: string;
    startsAt: Date;
    capacity: number | null;
    registrations: Partial<Record<EventRegistrationStatus, number>>;
    checkIns: number;
  }[];
  /** Live tasks by column, and how many were dropped (deleted). */
  tasks: { byStatus: Partial<Record<EventTaskStatus, number>>; dropped: number };
  /** Planned against actual, with the actuals' treasury gate unchanged. */
  budget: Pick<ProjectBudget, "planned" | "actuals">;
  debrief: { worked: string | null; improve: string | null };
}

/**
 * The bilan of an event project (GENERAL-174): what happened, read from the
 * rows the project already has, plus the debrief the BDE writes. A project
 * copied from this one reads it through its `copiedFrom`.
 */
@Injectable()
export class EventProjectBilanService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly projects: EventProjectsService,
    private readonly registrations: RegistrationsService,
    private readonly budget: EventProjectBudgetService,
  ) {}

  async bilan(projectId: string, user: AuthenticatedUser): Promise<ProjectBilan> {
    const project = await this.projects.requireProject(projectId);
    const appEvents = await this.db
      .select({
        id: events.id,
        title: events.title,
        startsAt: events.startsAt,
        capacity: events.capacity,
      })
      .from(events)
      .where(and(eq(events.projectId, projectId), isNull(events.deletedAt)))
      .orderBy(asc(events.startsAt));
    const ids = appEvents.map((e) => e.id);
    const [registrations, checkIns, tasks, budget] = await Promise.all([
      this.registrations.latestStatusCounts(ids),
      ids.length === 0
        ? []
        : this.db
            .select({ eventId: eventCheckIns.eventId, count: sql<number>`count(*)::int` })
            .from(eventCheckIns)
            .where(and(inArray(eventCheckIns.eventId, ids), isNull(eventCheckIns.deletedAt)))
            .groupBy(eventCheckIns.eventId),
      this.db
        .select({
          status: eventProjectTasks.status,
          dropped: sql<boolean>`${eventProjectTasks.deletedAt} is not null`,
          count: sql<number>`count(*)::int`,
        })
        .from(eventProjectTasks)
        .where(eq(eventProjectTasks.projectId, projectId))
        .groupBy(eventProjectTasks.status, sql`${eventProjectTasks.deletedAt} is not null`),
      this.budget.summary(projectId, user),
    ]);
    const checkInsOf = new Map(checkIns.map((c) => [c.eventId, c.count]));
    const byStatus: Partial<Record<EventTaskStatus, number>> = {};
    let dropped = 0;
    for (const t of tasks) {
      if (t.dropped) dropped += t.count;
      else byStatus[t.status] = t.count;
    }
    return {
      appEvents: appEvents.map((e) => ({
        ...e,
        registrations: registrations.get(e.id) ?? {},
        checkIns: checkInsOf.get(e.id) ?? 0,
      })),
      tasks: { byStatus, dropped },
      budget: { planned: budget.planned, actuals: budget.actuals },
      debrief: { worked: project.debriefWorked, improve: project.debriefImprove },
    };
  }
}
