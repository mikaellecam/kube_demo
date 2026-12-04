import { Inject, Injectable, Logger } from "@nestjs/common";
import { and, asc, desc, eq, inArray, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { user } from "@common/auth/entities/user.schema";
import { auditLogs } from "./audit-log.schema";
import { auditContext } from "./audit-context";

export type AuditAction = "CREATE" | "UPDATE" | "DELETE" | "READ";

export interface AuditEntry {
  userId: string;
  entityType: string;
  entityId: string;
  action: AuditAction;
  changes?: Record<string, unknown> | null;
  /** Real BDI when this write was performed under impersonation; else null. */
  impersonatedBy?: string | null;
}

/** One entity's audit trail, with the actors' display names resolved. */
export interface AuditTrailRow {
  id: string;
  at: Date;
  action: AuditAction;
  changes: unknown;
  actorName: string | null;
  impersonatorName: string | null;
}

/** A trail row that says which entity it belongs to, for feeds spanning several. */
export interface AuditFeedRow extends AuditTrailRow {
  entityType: string;
  entityId: string;
}

const impersonator = alias(user, "impersonator");

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /**
   * Persist a single audit event. Used both by the AuditInterceptor (for
   * regular controller writes) and by services that need to record events
   * outside the request/response cycle (permission resets, imports, etc.).
   */
  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.db.insert(auditLogs).values({
        userId: entry.userId,
        entityType: entry.entityType,
        entityId: entry.entityId,
        action: entry.action,
        changes: entry.changes ?? null,
        // Explicit value wins; otherwise inherit the request's impersonation
        // context so direct service-level record() calls keep BDI attribution.
        impersonatedBy: entry.impersonatedBy ?? auditContext.getStore()?.impersonatedBy ?? null,
      });
    } catch (err) {
      // Never let audit failures bubble up — log and swallow.
      this.logger.error(
        `Failed to write audit log for ${entry.entityType}#${entry.entityId}`,
        err as Error,
      );
    }
  }

  /**
   * The trail of one entity, oldest first. For feature-level histories shown
   * to the people who own the entity; the caller decides who may read it.
   */
  async trailOf(entityType: string, entityId: string): Promise<AuditTrailRow[]> {
    return this.db
      .select({
        id: auditLogs.id,
        at: auditLogs.timestamp,
        action: auditLogs.action,
        changes: auditLogs.changes,
        actorName: user.name,
        impersonatorName: impersonator.name,
      })
      .from(auditLogs)
      .leftJoin(user, eq(user.id, auditLogs.userId))
      .leftJoin(impersonator, eq(impersonator.id, auditLogs.impersonatedBy))
      .where(and(eq(auditLogs.entityType, entityType), eq(auditLogs.entityId, entityId)))
      .orderBy(asc(auditLogs.timestamp));
  }
  /**
   * The trails of several entities merged, newest first, capped at `limit`. For
   * feature feeds that cover an object and its parts (an event project and its
   * tasks); the caller decides who may read them and which entities to include.
   */
  async trailOfEntities(
    refs: { entityType: string; entityIds: string[] }[],
    limit = 200,
  ): Promise<AuditFeedRow[]> {
    const wanted = refs.filter((r) => r.entityIds.length > 0);
    if (wanted.length === 0) return [];
    return this.db
      .select({
        id: auditLogs.id,
        at: auditLogs.timestamp,
        action: auditLogs.action,
        changes: auditLogs.changes,
        actorName: user.name,
        impersonatorName: impersonator.name,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
      })
      .from(auditLogs)
      .leftJoin(user, eq(user.id, auditLogs.userId))
      .leftJoin(impersonator, eq(impersonator.id, auditLogs.impersonatedBy))
      .where(
        or(
          ...wanted.map((r) =>
            and(eq(auditLogs.entityType, r.entityType), inArray(auditLogs.entityId, r.entityIds)),
          ),
        ),
      )
      .orderBy(desc(auditLogs.timestamp))
      .limit(limit);
  }
}
