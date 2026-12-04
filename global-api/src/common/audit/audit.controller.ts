import { Controller, Get, Query, Inject, Param, ParseUUIDPipe } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { IsOptional, IsString, IsDateString, IsIn } from "class-validator";
import { and, desc, gte, lte, eq, ilike, sql, getTableColumns, type SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AuthGroup } from "@common/auth/types";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import * as schema from "@common/database/schema";
import { user } from "@common/auth/entities/user.schema";
import { auditLogs } from "./audit-log.schema";
import { redactSensitive } from "./audit.interceptor";
import { PaginationQueryDto } from "@common/dto/pagination.dto";

class AuditQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: "Filter by user id (Authentik sub)" })
  @IsOptional()
  @IsString()
  userId?: string;

  @ApiPropertyOptional({
    description: "Filter by entity type, e.g. organization, expense_report",
  })
  @IsOptional()
  @IsString()
  entityType?: string;

  @ApiPropertyOptional({ enum: ["CREATE", "UPDATE", "DELETE"] })
  @IsOptional()
  @IsIn(["CREATE", "UPDATE", "DELETE"])
  action?: "CREATE" | "UPDATE" | "DELETE";

  @ApiPropertyOptional({ description: "ISO start date (inclusive)" })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: "ISO end date (inclusive)" })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ description: "Full-text search on changes JSON" })
  @IsOptional()
  @IsString()
  search?: string;
}

/**
 * The table behind each audited `entityType`, for showing the element an entry
 * is about. Only types whose `entityId` is that table's own row id belong here;
 * one missing from the map just shows no element. Types with no table of their
 * own (settings singletons, imports, merges) are left out on purpose.
 */
const ENTITY_TABLES = new Map<string, PgTable>(
  Object.entries({
    account_deletion: schema.accountDeletions,
    ac_access: schema.acAccess,
    ac_alumnus: schema.acAlumni,
    ac_assembly: schema.acAssemblies,
    ac_assembly_attendance: schema.acAssemblyAttendance,
    ac_category: schema.acCategories,
    ac_charter: schema.acCharters,
    ac_charter_extension: schema.acCharterExtensions,
    ac_charter_reminder: schema.acCharterReminders,
    ac_charter_template: schema.acCharterTemplates,
    ac_document: schema.acDocuments,
    ac_document_category: schema.acDocumentCategories,
    ac_mandate: schema.acMandates,
    ac_member_role: schema.acMemberRoles,
    ac_pole: schema.acPoles,
    ac_quorum_rule: schema.acQuorumRules,
    ac_role: schema.acRoles,
    app_menu_item: schema.appMenuItems,
    app_submission: schema.appSubmissions,
    bank_account_config: schema.bankAccountConfig,
    bank_entry: schema.bankEntries,
    bde_pole: schema.bdePoles,
    bde_pole_member: schema.bdePoleMembers,
    bde_role: schema.bdeRoles,
    budget_allocation: schema.budgetAllocations,
    campus_building: schema.campusBuildings,
    contact_category: schema.contactCategories,
    contact_entry: schema.contactEntries,
    cotisant: schema.cotisants,
    cotisation_import: schema.cotisationImports,
    cotisation_import_row: schema.cotisationImportRows,
    cotisation_renewal: schema.cotisationRenewal,
    event: schema.events,
    event_registration: schema.eventRegistrations,
    expense_report: schema.expenseReports,
    feed_post: schema.feedPosts,
    filiere: schema.filieres,
    info_content_item: schema.infoContentItems,
    legal_document: schema.legalDocuments,
    notification_campaign: schema.notificationCampaigns,
    org_budget_line: schema.orgBudgetLines,
    org_category: schema.orgCategories,
    org_member: schema.orgMemberships,
    organization: schema.organizations,
    partner: schema.partners,
    partner_category: schema.partnerCategories,
    permanence_participant: schema.permanenceParticipants,
    permanence_payment: schema.permanencePayments,
    permanence_session: schema.permanenceSessions,
    permission_grant: schema.permissionGrants,
    place: schema.places,
    place_category: schema.placeCategories,
    problem_report: schema.problemReports,
    reconciliation: schema.reconciliations,
    spending_entity: schema.spendingEntities,
    student: schema.students,
    student_duplicate_dismissal: schema.studentDuplicateDismissals,
    student_identity: schema.studentIdentities,
    transaction: schema.transactions,
    treasury_request: schema.treasuryRequests,
    user: schema.user,
  }),
);

@ApiTags("audit")
@ApiBearerAuth()
@Controller("audit")
@AllowGroups(AuthGroup.BDI)
export class AuditController {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /**
   * The element an audit entry is about, as it stands now (not as it was at the
   * time of the entry). `record` is null once the row is hard-deleted.
   */
  @Get("entity/:entityType/:entityId")
  @ApiOperation({ summary: "Current state of an audited entity (BDI only)" })
  async entity(
    @Param("entityType") entityType: string,
    // audit_logs.entity_id is a uuid column, so every id worth asking about is one.
    @Param("entityId", ParseUUIDPipe) entityId: string,
  ) {
    const table = ENTITY_TABLES.get(entityType);
    const idColumn = table ? getTableColumns(table).id : undefined;
    if (!table || !idColumn) return { supported: false, record: null };
    const [row] = await this.db.select().from(table).where(eq(idColumn, entityId)).limit(1);
    return { supported: true, record: redactSensitive(row ?? null) };
  }

  @Get()
  @ApiOperation({ summary: "Paginated audit log (BDI only)" })
  async list(@Query() query: AuditQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const conditions: SQL[] = [];
    if (query.userId) conditions.push(eq(auditLogs.userId, query.userId));
    if (query.entityType) conditions.push(eq(auditLogs.entityType, query.entityType));
    if (query.action) conditions.push(eq(auditLogs.action, query.action));
    if (query.from) conditions.push(gte(auditLogs.timestamp, new Date(query.from)));
    if (query.to) conditions.push(lte(auditLogs.timestamp, new Date(query.to)));
    if (query.search) {
      conditions.push(ilike(sql<string>`${auditLogs.changes}::text`, `%${query.search}%`));
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const [rows, totalRows] = await Promise.all([
      this.db
        .select({
          id: auditLogs.id,
          userId: auditLogs.userId,
          userEmail: user.email,
          userName: user.name,
          entityType: auditLogs.entityType,
          entityId: auditLogs.entityId,
          action: auditLogs.action,
          changes: auditLogs.changes,
          timestamp: auditLogs.timestamp,
        })
        .from(auditLogs)
        .leftJoin(user, eq(auditLogs.userId, user.id))
        .where(where ?? sql`true`)
        .orderBy(desc(auditLogs.timestamp))
        .limit(limit)
        .offset((page - 1) * limit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(auditLogs)
        .where(where ?? sql`true`),
    ]);
    const total = totalRows[0]?.count ?? 0;
    return {
      data: rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }
}
