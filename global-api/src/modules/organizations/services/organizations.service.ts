import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Inject,
  NotFoundException,
} from "@nestjs/common";
import {
  and,
  asc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  desc,
  type SQL,
} from "drizzle-orm";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import {
  ORGANIZATION_CREATED,
  type OrganizationCreatedPayload,
} from "@common/events/organization.events";
import { acCharters } from "@modules/documents/entities/ac-charter.schema";
import { acMemberRoles } from "@modules/ac-structure/entities/ac-member-role.schema";
import {
  organizations,
  type Organization,
  type OrganizationLegalInfo,
} from "../entities/organization.schema";
import { SpendingEntitiesService } from "./spending-entities.service";
import { expenseReports } from "@modules/treasury/expense-reports/entities/expense-report.schema";
import {
  BulkCreateOrganizationsDto,
  type BulkCreateOrganizationsError,
  CreateOrganizationDto,
  OrganizationQueryDto,
  OrganizationStatus,
  OrganizationType,
  UpdateOrganizationDto,
} from "../dto/organization.dto";
import type { PaginatedResult } from "@common/dto/pagination.dto";
import type { AcDirectoryBaseItem } from "../dto/ac-directory.dto";

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** One row of the BDE-side A&C overview base set. */
export interface AcOverviewBaseItem {
  id: string;
  name: string;
  slug: string;
  type: "CLUB" | "ASSOCIATION";
  status: "ACTIVE" | "ARCHIVED";
  contactEmail: string | null;
}

@Injectable()
export class OrganizationsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly spendingEntities: SpendingEntitiesService,
    private readonly events: EventEmitter2,
  ) {}

  async list(query: OrganizationQueryDto): Promise<PaginatedResult<Organization>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const conditions: SQL[] = [];
    if (query.status === OrganizationStatus.ARCHIVED) {
      conditions.push(isNotNull(organizations.deletedAt));
    } else {
      conditions.push(isNull(organizations.deletedAt));
    }
    if (query.type) conditions.push(eq(organizations.type, query.type));
    if (query.status) conditions.push(eq(organizations.status, query.status));
    if (query.search) {
      conditions.push(ilike(organizations.name, `%${query.search}%`));
    }
    const where = and(...conditions);

    const [rows, totalRows] = await Promise.all([
      this.db
        .select()
        .from(organizations)
        .where(where)
        .orderBy(desc(organizations.createdAt))
        .limit(limit)
        .offset((page - 1) * limit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(organizations)
        .where(where),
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

  async findById(id: string): Promise<Organization> {
    const [row] = await this.db
      .select()
      .from(organizations)
      .where(and(eq(organizations.id, id), isNull(organizations.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Organization ${id} not found`);
    return row;
  }

  async findBySlug(slug: string): Promise<Organization | null> {
    const [row] = await this.db
      .select()
      .from(organizations)
      .where(and(eq(organizations.slug, slug), isNull(organizations.deletedAt)))
      .limit(1);
    return row ?? null;
  }

  /**
   * Student-facing directory of associations & clubs for the mobile app (the
   * "Assos & Clubs" page). Returns every non-deleted CLUB/ASSOCIATION org,
   * alphabetical — the UMBRELLA (BDE itself) is excluded via the type filter.
   * Dormant (ARCHIVED) orgs stay listed: `status` is what lets the app badge
   * them "En sommeil" (GENERAL-203). The content module enriches each row with
   * the org's themes + APPROVED profile.
   */
  async listAcDirectory(): Promise<AcDirectoryBaseItem[]> {
    const rows = await this.db
      .select({
        id: organizations.id,
        name: organizations.name,
        slug: organizations.slug,
        type: organizations.type,
        status: organizations.status,
      })
      .from(organizations)
      .where(
        and(
          isNull(organizations.deletedAt),
          inArray(organizations.type, [OrganizationType.CLUB, OrganizationType.ASSOCIATION]),
        ),
      )
      .orderBy(asc(organizations.name));

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      type: row.type as AcDirectoryBaseItem["type"],
      status: row.status,
    }));
  }

  /**
   * Base set for the BDE-side Assos & Clubs overview: the active CLUB and
   * ASSOCIATION orgs with the identity columns that table shows. Separate from
   * `listAcDirectory` on purpose — that one feeds the mobile app and must not
   * grow `contactEmail`, which the students' payload has no use for. (`status`
   * is in both: the app badges dormant orgs, GENERAL-203.)
   */
  async listAcOverviewBase(): Promise<AcOverviewBaseItem[]> {
    const rows = await this.db
      .select({
        id: organizations.id,
        name: organizations.name,
        slug: organizations.slug,
        type: organizations.type,
        status: organizations.status,
        contactEmail: organizations.contactEmail,
      })
      .from(organizations)
      .where(
        and(
          isNull(organizations.deletedAt),
          inArray(organizations.type, [OrganizationType.CLUB, OrganizationType.ASSOCIATION]),
        ),
      )
      .orderBy(asc(organizations.name));

    return rows.map((row) => ({
      ...row,
      type: row.type as AcOverviewBaseItem["type"],
      status: row.status,
    }));
  }

  /**
   * The UMBRELLA org's id: the BDE itself, and therefore the owner of the BDE's
   * own treasury books (`transactions.owner_org_id` and friends).
   *
   * Memoised because it is now read on every ledger write and the row is a
   * singleton that `create` refuses to duplicate and `archive`/`remove` refuse
   * to delete. Only a successful lookup is cached: on a freshly provisioned
   * database the row does not exist until somebody saves the Infos BDE page,
   * and caching the miss would keep the API broken until a restart.
   */
  private umbrellaIdCache: string | null = null;

  async umbrellaOrgId(): Promise<string> {
    if (this.umbrellaIdCache) return this.umbrellaIdCache;
    const [row] = await this.db
      .select({ id: organizations.id })
      .from(organizations)
      .where(
        and(eq(organizations.type, OrganizationType.UMBRELLA), isNull(organizations.deletedAt)),
      )
      .limit(1);
    if (!row) {
      throw new NotFoundException(
        "Aucune organisation BDE n'est enregistrée. Renseigne les infos du BDE avant d'utiliser la trésorerie.",
      );
    }
    this.umbrellaIdCache = row.id;
    return row.id;
  }

  async create(dto: CreateOrganizationDto, userId: string): Promise<Organization> {
    if (dto.type === OrganizationType.UMBRELLA) {
      const existingUmbrella = await this.db
        .select({ id: organizations.id })
        .from(organizations)
        .where(
          and(eq(organizations.type, OrganizationType.UMBRELLA), isNull(organizations.deletedAt)),
        )
        .limit(1);
      if (existingUmbrella.length > 0) {
        throw new BadRequestException("An UMBRELLA organization already exists");
      }
    }

    const slug = dto.slug ?? slugify(dto.name);
    if (!slug) {
      throw new BadRequestException("Could not derive a slug from name");
    }

    const existing = await this.db
      .select({ name: organizations.name, slug: organizations.slug })
      .from(organizations)
      .where(
        and(
          isNull(organizations.deletedAt),
          or(eq(organizations.name, dto.name), eq(organizations.slug, slug)),
        ),
      )
      .limit(1);
    if (existing.length > 0) {
      throw new BadRequestException(
        existing[0].name === dto.name
          ? `Une organisation nommée "${dto.name}" existe déjà.`
          : `Une organisation avec le slug "${slug}" existe déjà.`,
      );
    }

    const [row] = await this.db
      .insert(organizations)
      .values({
        name: dto.name,
        slug,
        type: dto.type,
        contactEmail: dto.contactEmail ?? null,
        legalInfo: dto.legalInfo ?? null,
      })
      .returning();

    await this.spendingEntities.createOrgLineForOrg(row.id, row.name, userId);
    this.announceCreated(row.id, row.type);

    return row;
  }

  async bulkCreate(
    dto: BulkCreateOrganizationsDto,
    userId: string,
  ): Promise<{ created: Organization[] }> {
    const prepared = dto.items.map((item, index) => ({
      index,
      name: item.name.trim(),
      slug: slugify(item.name),
      type: item.type,
    }));

    const errors: BulkCreateOrganizationsError[] = [];

    const missingSlug = prepared.find((p) => !p.slug);
    if (missingSlug) {
      throw new BadRequestException({
        message: `Could not derive a slug from name "${missingSlug.name}"`,
        errors: [
          { index: missingSlug.index, name: missingSlug.name, reason: "duplicate-slug" as const },
        ],
      });
    }

    const seenNames = new Map<string, number>();
    const seenSlugs = new Map<string, number>();
    for (const p of prepared) {
      const nameKey = p.name.toLowerCase();
      if (seenNames.has(nameKey) || seenSlugs.has(p.slug)) {
        errors.push({ index: p.index, name: p.name, reason: "duplicate-in-payload" });
        continue;
      }
      seenNames.set(nameKey, p.index);
      seenSlugs.set(p.slug, p.index);
    }

    const result = await this.db.transaction(async (tx) => {
      const names = prepared.map((p) => p.name);
      const slugs = prepared.map((p) => p.slug);
      const existing = await tx
        .select({ name: organizations.name, slug: organizations.slug })
        .from(organizations)
        .where(
          and(
            isNull(organizations.deletedAt),
            or(inArray(organizations.name, names), inArray(organizations.slug, slugs)),
          ),
        );

      if (existing.length > 0) {
        const existingNames = new Set(existing.map((e) => e.name.toLowerCase()));
        const existingSlugs = new Set(existing.map((e) => e.slug));
        for (const p of prepared) {
          if (existingNames.has(p.name.toLowerCase())) {
            errors.push({ index: p.index, name: p.name, reason: "duplicate-name" });
          } else if (existingSlugs.has(p.slug)) {
            errors.push({ index: p.index, name: p.name, reason: "duplicate-slug" });
          }
        }
      }

      if (errors.length > 0) {
        throw new BadRequestException({
          message: "One or more organizations conflict with existing data",
          errors,
        });
      }

      const inserted = await tx
        .insert(organizations)
        .values(
          prepared.map((p) => ({
            name: p.name,
            slug: p.slug,
            type: p.type,
          })),
        )
        .returning();

      return { created: inserted };
    });

    for (const org of result.created) {
      await this.spendingEntities.createOrgLineForOrg(org.id, org.name, userId);
      // The path that gets forgotten. `create` is the one everybody remembers,
      // and a bulk-imported club with an empty role catalogue looks like a
      // broken page rather than a missing side effect.
      this.announceCreated(org.id, org.type);
    }

    return result;
  }

  /**
   * An A&C editing the two fields that decide whether it can be REACHED.
   *
   * Deliberately not `update()` with a narrowed DTO. That method can rename an
   * organization, change its type and archive it, and the only thing standing
   * between an A&C and those would be whatever the DTO happened to omit. A
   * separate method cannot do them at all, whatever a future DTO gains.
   *
   * `contactEmail` in particular is where the charter reminders go: an
   * association whose address is a former president's mailbox is warned into a
   * void and then blocked, and until now it had no way to fix that itself.
   */
  async updateOwnContact(
    id: string,
    input: { contactEmail?: string | null; contactPhone?: string | null },
  ): Promise<Organization> {
    const existing = await this.findById(id);

    const legalInfo: OrganizationLegalInfo | null =
      input.contactPhone === undefined
        ? (existing.legalInfo ?? null)
        : { ...(existing.legalInfo ?? {}), contactPhone: input.contactPhone ?? undefined };

    const [row] = await this.db
      .update(organizations)
      .set({
        ...(input.contactEmail !== undefined ? { contactEmail: input.contactEmail || null } : {}),
        ...(legalInfo !== null ? { legalInfo } : {}),
        updatedAt: new Date(),
      })
      .where(eq(organizations.id, id))
      .returning();
    return row;
  }

  async update(id: string, dto: UpdateOrganizationDto): Promise<Organization> {
    const existing = await this.findById(id);

    if (
      (existing.type as OrganizationType) === OrganizationType.UMBRELLA &&
      dto.status === OrganizationStatus.ARCHIVED
    ) {
      throw new ForbiddenException("The UMBRELLA organization cannot be archived");
    }

    const slug = dto.slug ?? (dto.name ? slugify(dto.name) : undefined);

    const [row] = await this.db
      .update(organizations)
      .set({
        ...(dto.name !== undefined && { name: dto.name }),
        ...(slug !== undefined && { slug }),
        ...(dto.type !== undefined && { type: dto.type }),
        ...(dto.status !== undefined && { status: dto.status }),
        ...(dto.contactEmail !== undefined && {
          contactEmail: dto.contactEmail || null,
        }),
        ...(dto.legalInfo !== undefined && { legalInfo: dto.legalInfo }),
        updatedAt: new Date(),
      })
      .where(and(eq(organizations.id, id), isNull(organizations.deletedAt)))
      .returning();
    return row;
  }

  async archive(id: string, userId: string): Promise<Organization> {
    const existing = await this.findById(id);
    if ((existing.type as OrganizationType) === OrganizationType.UMBRELLA) {
      throw new ForbiddenException("The UMBRELLA organization cannot be archived");
    }
    const [row] = await this.db
      .update(organizations)
      .set({
        status: OrganizationStatus.ARCHIVED,
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(organizations.id, id))
      .returning();
    await this.spendingEntities.archiveOrgLineForOrg(id, userId);
    return row;
  }

  async restore(id: string, userId: string): Promise<Organization> {
    const [row] = await this.db
      .update(organizations)
      .set({
        status: OrganizationStatus.ACTIVE,
        deletedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(organizations.id, id))
      .returning();
    if (!row) throw new NotFoundException(`Organization ${id} not found`);
    await this.spendingEntities.restoreOrgLineForOrg(id, userId);
    return row;
  }

  /**
   * Hard-delete an org. Only allowed when the org is already archived and
   * carries no historical attachments (NDFs, transactions, budgets). The
   * cascade is delegated to `SpendingEntitiesService.permanentDeleteForOrg`
   * which performs its own attachment check. UMBRELLA is never deletable.
   */
  async permanentDelete(id: string, userId: string): Promise<void> {
    const [existing] = await this.db
      .select({
        id: organizations.id,
        type: organizations.type,
        deletedAt: organizations.deletedAt,
      })
      .from(organizations)
      .where(eq(organizations.id, id))
      .limit(1);
    if (!existing) throw new NotFoundException(`Organization ${id} not found`);
    if ((existing.type as OrganizationType) === OrganizationType.UMBRELLA) {
      throw new ForbiddenException("The UMBRELLA organization cannot be deleted");
    }
    if (!existing.deletedAt) {
      throw new BadRequestException(
        "L'organisation doit d'abord être archivée avant suppression définitive.",
      );
    }

    const [ndf] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(expenseReports)
      .where(eq(expenseReports.submittedForOrgId, id));
    if ((ndf?.count ?? 0) > 0) {
      throw new BadRequestException(
        "Impossible : des notes de frais référencent cette organisation. Supprimez-les ou réattribuez-les avant de supprimer définitivement.",
      );
    }

    // Two more RESTRICT foreign keys point here, and without a count first they
    // surface as a raw 23503 rather than as something a human can act on. The
    // charter one has existed since 0079 and was never checked; the role one
    // arrives with 0081.
    const [charters] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(acCharters)
      .where(eq(acCharters.orgId, id));
    if ((charters?.count ?? 0) > 0) {
      throw new BadRequestException(
        "Impossible : des chartes signées référencent cette organisation. Elles doivent être conservées, archivez l'organisation plutôt que de la supprimer.",
      );
    }

    // Rôle assignments block the erasure too, and this check is a DELIBERATE
    // restriction rather than a translation of a database error.
    //
    // Postgres would in fact let the delete through: `ac_member_roles` cascades
    // from `org_memberships`, and `role_id` is ON DELETE NO ACTION (not
    // RESTRICT) precisely so the two cascade paths reaching that table cannot
    // abort each other. Verified against a real instance.
    //
    // It is refused anyway, for the same reason the two checks above exist: an
    // org whose organigramme is still populated is one somebody is using, and
    // erasing it silently takes every past mandate's structure with it. Archive
    // is the reversible answer; this is the irreversible one, and it is
    // BDI-only. To free it, restore the org, clear the assignments, archive it
    // again.
    const [assignments] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(acMemberRoles)
      .where(eq(acMemberRoles.orgId, id));
    if ((assignments?.count ?? 0) > 0) {
      throw new BadRequestException(
        `Impossible : ${assignments.count} attribution${
          assignments.count > 1 ? "s de rôles référencent" : " de rôle référence"
        } encore cette organisation, y compris pour les mandats passés. Retirez-les depuis l'organigramme avant la suppression définitive.`,
      );
    }

    await this.spendingEntities.permanentDeleteForOrg(id, userId);
    await this.db.delete(organizations).where(eq(organizations.id, id));
  }
  /**
   * Tell the rest of the platform a club exists.
   *
   * Fire and forget: modules/ac-structure listens and seeds the role catalogue.
   * An event rather than a direct call because ac-structure already imports this
   * module for AcMandatesService, so calling into it would close a cycle. See
   * common/events/organization.events.ts.
   */
  private announceCreated(orgId: string, type: string): void {
    this.events.emit(ORGANIZATION_CREATED, {
      orgId,
      type,
    } satisfies OrganizationCreatedPayload);
  }
}
