import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import {
  ORGANIZATION_CREATED,
  type OrganizationCreatedPayload,
} from "@common/events/organization.events";
import { acRoles, type AcRole } from "../entities/ac-role.schema";
import { acPoles, type AcPole } from "../entities/ac-pole.schema";
import { acMandates } from "@modules/organizations/entities/ac-mandate.schema";
import { acMemberRoles } from "../entities/ac-member-role.schema";
import type {
  AcPoleDto,
  AcRoleDto,
  AcRoleScope,
  AcStructureDto,
  CreateAcPoleDto,
  CreateAcRoleDto,
  UpdateAcPoleDto,
  UpdateAcRoleDto,
} from "../dto/ac-structure.dto";

/**
 * The eleven roles every club and association starts with.
 *
 * The two `officerKind` entries are what keep `ac_mandates.president_membership_id`
 * and `treasurer_membership_id` resolvable after an org renames its roles: the
 * name is theirs to change, the meaning is not.
 *
 * `inCa` is the CA rule made explicit, and it is NOT a per-org preference: the
 * whole bureau sits on the conseil d'administration, and so does a pôle's
 * Responsable. Nothing exposes it as a toggle. It stays a stamped column rather
 * than a name match so an org that renames "Responsable" keeps its CA, exactly
 * as `officerKind` keeps the mandate's officers resolvable through a rename.
 */
export const DEFAULT_AC_ROLES: ReadonlyArray<{
  name: string;
  scope: AcRoleScope;
  officerKind: "PRESIDENT" | "TREASURER" | null;
  inCa: boolean;
}> = [
  { name: "Président", scope: "BUREAU", officerKind: "PRESIDENT", inCa: true },
  { name: "Vice Président", scope: "BUREAU", officerKind: null, inCa: true },
  { name: "Vice Président Interne", scope: "BUREAU", officerKind: null, inCa: true },
  { name: "VPE", scope: "BUREAU", officerKind: null, inCa: true },
  { name: "VPRE", scope: "BUREAU", officerKind: null, inCa: true },
  { name: "Trésorier", scope: "BUREAU", officerKind: "TREASURER", inCa: true },
  { name: "Vice Trésorier", scope: "BUREAU", officerKind: null, inCa: true },
  { name: "Secrétaire", scope: "BUREAU", officerKind: null, inCa: true },
  { name: "Responsable", scope: "POLE", officerKind: null, inCa: true },
  { name: "Vice Responsable", scope: "POLE", officerKind: null, inCa: false },
  { name: "Membre", scope: "POLE", officerKind: null, inCa: false },
];

/**
 * The per-org catalogue of roles and pôles.
 *
 * Two rules here are not obvious from the schema and are the reason BDE defects
 * 1 and 2 do not come back:
 *
 * 1. Both tables are only ever SOFT-deleted, so the database-level `NO ACTION`
 *    on `ac_member_roles.role_id` never fires. Refusing to archive a role or a
 *    pôle that still has holders is therefore not a nicety, it is the whole
 *    guard. Without it an org archives "Responsable" and every holder keeps a
 *    live row pointing at a dead role.
 * 2. A role carrying an `officerKind` can be renamed but never deleted, because
 *    `AcMandatesService` structurally needs somewhere to point.
 */
@Injectable()
export class AcStructureService {
  private readonly logger = new Logger(AcStructureService.name);

  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  // ───────────────────────────────────────────────────────────
  // Seeding
  // ───────────────────────────────────────────────────────────

  @OnEvent(ORGANIZATION_CREATED)
  async onOrganizationCreated(payload: OrganizationCreatedPayload): Promise<void> {
    if (payload.type !== "CLUB" && payload.type !== "ASSOCIATION") return;
    try {
      await this.ensureDefaultRoles(payload.orgId);
    } catch (err) {
      // Fire and forget by design (see organization.events.ts): a failure must
      // not roll back the org creation. The catalogue is recoverable from the
      // dashboard's "Réinitialiser les rôles par défaut".
      this.logger.error(`Could not seed the role catalogue for org ${payload.orgId}`, err);
    }
  }

  /**
   * Insert any missing default role. Idempotent, so it is safe from the creation
   * event, from `bulkCreate`, and from the dashboard's reset action.
   *
   * Deliberately NOT called from a read path. A read that writes is how a
   * refused request ends up mutating state, which is the lesson
   * `CotisationBatchesService.isBatchSettled` was written from.
   */
  async ensureDefaultRoles(orgId: string): Promise<{ created: number }> {
    const inserted = await this.db
      .insert(acRoles)
      .values(
        DEFAULT_AC_ROLES.map((role, index) => ({
          orgId,
          name: role.name,
          scope: role.scope,
          sortOrder: index < 8 ? index : index - 8,
          officerKind: role.officerKind,
          inCa: role.inCa,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: acRoles.id });
    return { created: inserted.length };
  }

  // ───────────────────────────────────────────────────────────
  // Reads
  // ───────────────────────────────────────────────────────────

  async listCatalogue(orgId: string): Promise<AcStructureDto> {
    const [roles, poles, holders] = await Promise.all([
      this.db
        .select()
        .from(acRoles)
        .where(and(eq(acRoles.orgId, orgId), isNull(acRoles.deletedAt)))
        .orderBy(asc(acRoles.scope), asc(acRoles.sortOrder), asc(acRoles.name)),
      this.db
        .select()
        .from(acPoles)
        .where(and(eq(acPoles.orgId, orgId), isNull(acPoles.deletedAt)))
        .orderBy(asc(acPoles.sortOrder), asc(acPoles.name)),
      this.holderCounts(orgId),
    ]);
    return {
      roles: roles.map((r) => toRoleDto(r, false, holders.byRole.get(r.id) ?? 0)),
      poles: poles.map((p) => toPoleDto(p, false, holders.byPole.get(p.id) ?? 0)),
    };
  }

  /**
   * The catalogue as a chart needs it: every LIVE role and pôle, plus any
   * archived one a member of the mandate being drawn still holds.
   *
   * Without the second half, retiring a pôle this year would erase it from last
   * year's org chart, which is BDE defect 1 in a new place. The archived ones
   * come back flagged so the client can label them.
   */
  async catalogueForChart(
    orgId: string,
    referencedRoleIds: string[],
    referencedPoleIds: string[],
  ): Promise<AcStructureDto> {
    const [roles, poles] = await Promise.all([
      this.db
        .select()
        .from(acRoles)
        .where(
          and(
            eq(acRoles.orgId, orgId),
            referencedRoleIds.length > 0
              ? sql`(${acRoles.deletedAt} IS NULL OR ${inArray(acRoles.id, referencedRoleIds)})`
              : isNull(acRoles.deletedAt),
          ),
        )
        .orderBy(asc(acRoles.scope), asc(acRoles.sortOrder), asc(acRoles.name)),
      this.db
        .select()
        .from(acPoles)
        .where(
          and(
            eq(acPoles.orgId, orgId),
            referencedPoleIds.length > 0
              ? sql`(${acPoles.deletedAt} IS NULL OR ${inArray(acPoles.id, referencedPoleIds)})`
              : isNull(acPoles.deletedAt),
          ),
        )
        .orderBy(asc(acPoles.sortOrder), asc(acPoles.name)),
    ]);
    return {
      roles: roles.map((r) => toRoleDto(r, r.deletedAt !== null)),
      poles: poles.map((p) => toPoleDto(p, p.deletedAt !== null)),
    };
  }

  async requireRole(orgId: string, roleId: string): Promise<AcRole> {
    const [row] = await this.db
      .select()
      .from(acRoles)
      .where(and(eq(acRoles.id, roleId), eq(acRoles.orgId, orgId), isNull(acRoles.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Ce rôle n'existe pas dans votre organisation.");
    return row;
  }

  async requirePole(orgId: string, poleId: string): Promise<AcPole> {
    const [row] = await this.db
      .select()
      .from(acPoles)
      .where(and(eq(acPoles.id, poleId), eq(acPoles.orgId, orgId), isNull(acPoles.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Ce pôle n'existe pas dans votre organisation.");
    return row;
  }

  /** The role carrying an officer kind, used by the passation to fill the bureau. */
  async officerRole(orgId: string, kind: "PRESIDENT" | "TREASURER"): Promise<AcRole | null> {
    const [row] = await this.db
      .select()
      .from(acRoles)
      .where(
        and(eq(acRoles.orgId, orgId), eq(acRoles.officerKind, kind), isNull(acRoles.deletedAt)),
      )
      .limit(1);
    return row ?? null;
  }

  // ───────────────────────────────────────────────────────────
  // Roles
  // ───────────────────────────────────────────────────────────

  async createRole(orgId: string, dto: CreateAcRoleDto): Promise<AcRoleDto> {
    const [{ maxOrder }] = await this.db
      .select({ maxOrder: sql<number>`coalesce(max(${acRoles.sortOrder}), -1)::int` })
      .from(acRoles)
      .where(
        and(eq(acRoles.orgId, orgId), eq(acRoles.scope, dto.scope), isNull(acRoles.deletedAt)),
      );
    const row = await this.db
      .insert(acRoles)
      .values({
        orgId,
        name: dto.name.trim(),
        scope: dto.scope,
        sortOrder: maxOrder + 1,
        // The CA rule, applied rather than asked: every bureau rôle sits on the
        // conseil d'administration, a pôle rôle does not (the seeded
        // "Responsable" is the one exception, stamped by the seed). Clients
        // cannot send this, so a custom rôle cannot land on the CA by accident
        // or be quietly kept off it.
        inCa: dto.scope === "BUREAU",
      })
      .returning()
      .then((rows) => rows[0])
      .catch((err: unknown) => {
        throw translateDuplicate(err, `Le rôle "${dto.name.trim()}" existe déjà.`);
      });
    return toRoleDto(row, false, 0);
  }

  async updateRole(orgId: string, roleId: string, dto: UpdateAcRoleDto): Promise<AcRoleDto> {
    await this.requireRole(orgId, roleId);
    const patch: Partial<typeof acRoles.$inferInsert> = { updatedAt: new Date() };
    if (dto.name !== undefined) patch.name = dto.name.trim();
    // `officerKind` and `inCa` are both absent from the DTO on purpose. Renaming
    // Président to Chef must keep the mandate resolvable, and letting an org
    // move the kind around would make `ac_mandates` point at whatever was saved
    // last. `inCa` follows the CA rule and is not a preference: the bureau IS
    // the CA, plus the pôle Responsable.
    const row = await this.db
      .update(acRoles)
      .set(patch)
      .where(eq(acRoles.id, roleId))
      .returning()
      .then((rows) => rows[0])
      .catch((err: unknown) => {
        throw translateDuplicate(err, `Le rôle "${dto.name?.trim()}" existe déjà.`);
      });
    return toRoleDto(row, false);
  }

  async archiveRole(orgId: string, roleId: string): Promise<{ id: string }> {
    const role = await this.requireRole(orgId, roleId);
    if (role.officerKind) {
      throw new BadRequestException(
        `Le rôle "${role.name}" ne peut pas être supprimé, il identifie le ${
          role.officerKind === "PRESIDENT" ? "président" : "trésorier"
        } du mandat. Vous pouvez le renommer.`,
      );
    }
    const holders = await this.countHolders(orgId, acMemberRoles.roleId, roleId);
    if (holders > 0) {
      throw new ConflictException(
        `${holders} ${holders > 1 ? "personnes occupent" : "personne occupe"} encore le rôle "${
          role.name
        }". ${holders > 1 ? "Retirez-le-leur" : "Retirez-le-lui"} avant de le supprimer.`,
      );
    }
    await this.db
      .update(acRoles)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(acRoles.id, roleId));
    return { id: roleId };
  }

  async reorderRoles(orgId: string, scope: AcRoleScope, ids: string[]): Promise<AcStructureDto> {
    assertDistinct(ids);
    await this.db.transaction(async (tx) => {
      for (const [index, id] of ids.entries()) {
        await tx
          .update(acRoles)
          .set({ sortOrder: index, updatedAt: new Date() })
          .where(and(eq(acRoles.id, id), eq(acRoles.orgId, orgId), eq(acRoles.scope, scope)));
      }
    });
    return this.listCatalogue(orgId);
  }

  // ───────────────────────────────────────────────────────────
  // Pôles
  // ───────────────────────────────────────────────────────────

  async createPole(orgId: string, dto: CreateAcPoleDto): Promise<AcPoleDto> {
    const name = dto.name.trim();
    const [{ maxOrder }] = await this.db
      .select({ maxOrder: sql<number>`coalesce(max(${acPoles.sortOrder}), -1)::int` })
      .from(acPoles)
      .where(and(eq(acPoles.orgId, orgId), isNull(acPoles.deletedAt)));
    const row = await this.db
      .insert(acPoles)
      .values({ orgId, name, slug: slugify(name), sortOrder: maxOrder + 1 })
      .returning()
      .then((rows) => rows[0])
      .catch((err: unknown) => {
        throw translateDuplicate(err, `Le pôle "${name}" existe déjà.`);
      });
    return toPoleDto(row, false, 0);
  }

  async updatePole(orgId: string, poleId: string, dto: UpdateAcPoleDto): Promise<AcPoleDto> {
    await this.requirePole(orgId, poleId);
    const patch: Partial<typeof acPoles.$inferInsert> = { updatedAt: new Date() };
    if (dto.name !== undefined) {
      patch.name = dto.name.trim();
      patch.slug = slugify(dto.name.trim());
    }
    const row = await this.db
      .update(acPoles)
      .set(patch)
      .where(eq(acPoles.id, poleId))
      .returning()
      .then((rows) => rows[0])
      .catch((err: unknown) => {
        throw translateDuplicate(err, `Le pôle "${dto.name?.trim()}" existe déjà.`);
      });
    return toPoleDto(row, false);
  }

  /**
   * Retire a pôle.
   *
   * `releaseMembers` is what the client sends once it has told the person, by
   * name, which members are about to lose their place: their POLE-scope
   * assignments in the current mandate are dropped and they fall back into the
   * unaffiliated "Membres" group on the organigramme. Their roster row is not
   * touched, and neither is any PAST mandate, so last year's chart keeps drawing
   * the pôle and everyone who was in it (the chart resolves an archived pôle by
   * id precisely so it can).
   *
   * Without the flag this still refuses. Deleting a team silently and taking six
   * people's assignments with it is not something a mis-click may do.
   */
  async archivePole(
    orgId: string,
    poleId: string,
    releaseMembers = false,
  ): Promise<{ id: string; released: number }> {
    const pole = await this.requirePole(orgId, poleId);
    const holders = await this.countHolders(orgId, acMemberRoles.poleId, poleId);
    if (holders > 0 && !releaseMembers) {
      throw new ConflictException(
        `${holders} ${holders > 1 ? "personnes font" : "personne fait"} encore partie du pôle "${
          pole.name
        }". Déplacez-les ou retirez-leur le rôle avant de supprimer le pôle.`,
      );
    }
    const now = new Date();
    let released = 0;
    await this.db.transaction(async (tx) => {
      if (holders > 0) {
        const dropped = await tx
          .delete(acMemberRoles)
          .where(
            and(
              eq(acMemberRoles.poleId, poleId),
              eq(acMemberRoles.orgId, orgId),
              sql`${acMemberRoles.mandateYear} = ${this.currentStructureYear(orgId)}`,
            ),
          )
          .returning({ id: acMemberRoles.id });
        released = dropped.length;
      }
      await tx
        .update(acPoles)
        .set({ deletedAt: now, updatedAt: now })
        .where(eq(acPoles.id, poleId));
    });
    return { id: poleId, released };
  }

  async reorderPoles(orgId: string, ids: string[]): Promise<AcStructureDto> {
    assertDistinct(ids);
    await this.db.transaction(async (tx) => {
      for (const [index, id] of ids.entries()) {
        await tx
          .update(acPoles)
          .set({ sortOrder: index, updatedAt: new Date() })
          .where(and(eq(acPoles.id, id), eq(acPoles.orgId, orgId)));
      }
    });
    return this.listCatalogue(orgId);
  }

  // ───────────────────────────────────────────────────────────
  // Internals
  // ───────────────────────────────────────────────────────────

  /**
   * The org's current mandate year, as a subquery.
   *
   * Everything below is scoped to it, and that scope is the whole design of the
   * archive guard. Counting holders across EVERY mandate would mean a pôle used
   * once, three years ago, could never be retired: the guard would refuse
   * forever with no way out of the UI. Retiring something only the past uses is
   * safe, because the chart resolves archived pôles and roles by id and keeps
   * drawing them in historical organigrammes.
   *
   * Taken from `ac_mandates`, NOT from max(mandate_year) over the assignments
   * themselves. That earlier version drifted: empty the current year (by
   * releasing a pôle's members, say) and "the newest year with assignments"
   * silently becomes a PAST one, so the next delete would reach back and rewrite
   * history. A live test caught exactly that.
   *
   * The fallback covers an org with roster rows but no recorded term, where
   * there is nothing better to go on and at most one year of data anyway.
   */
  private currentStructureYear(orgId: string) {
    return sql`COALESCE(
      (
        SELECT max(${acMandates.mandateYear}) FROM ${acMandates}
        WHERE ${acMandates.orgId} = ${orgId} AND ${acMandates.deletedAt} IS NULL
      ),
      (
        SELECT max(${acMemberRoles.mandateYear}) FROM ${acMemberRoles}
        WHERE ${acMemberRoles.orgId} = ${orgId}
      )
    )`;
  }

  /** Holders of a role or a pôle in the org's newest structured mandate. */
  private async countHolders(
    orgId: string,
    column: typeof acMemberRoles.roleId | typeof acMemberRoles.poleId,
    value: string,
  ): Promise<number> {
    const [row] = await this.db
      .select({ total: count() })
      .from(acMemberRoles)
      .where(
        and(
          eq(column, value),
          eq(acMemberRoles.orgId, orgId),
          sql`${acMemberRoles.mandateYear} = ${this.currentStructureYear(orgId)}`,
        ),
      );
    return Number(row?.total ?? 0);
  }

  private async holderCounts(
    orgId: string,
  ): Promise<{ byRole: Map<string, number>; byPole: Map<string, number> }> {
    const rows = await this.db
      .select({
        roleId: acMemberRoles.roleId,
        poleId: acMemberRoles.poleId,
        total: count(),
      })
      .from(acMemberRoles)
      .where(
        and(
          eq(acMemberRoles.orgId, orgId),
          sql`${acMemberRoles.mandateYear} = ${this.currentStructureYear(orgId)}`,
        ),
      )
      .groupBy(acMemberRoles.roleId, acMemberRoles.poleId);
    const byRole = new Map<string, number>();
    const byPole = new Map<string, number>();
    for (const row of rows) {
      const total = Number(row.total);
      byRole.set(row.roleId, (byRole.get(row.roleId) ?? 0) + total);
      if (row.poleId) byPole.set(row.poleId, (byPole.get(row.poleId) ?? 0) + total);
    }
    return { byRole, byPole };
  }
}

function assertDistinct(ids: string[]): void {
  if (new Set(ids).size !== ids.length) {
    throw new BadRequestException("Le nouvel ordre contient deux fois le même élément.");
  }
}

function toRoleDto(row: AcRole, archived: boolean, holders?: number): AcRoleDto {
  return {
    id: row.id,
    name: row.name,
    scope: row.scope,
    sortOrder: row.sortOrder,
    officerKind: row.officerKind,
    inCa: row.inCa,
    archived,
    ...(holders === undefined ? {} : { holders }),
  };
}

function toPoleDto(row: AcPole, archived: boolean, holders?: number): AcPoleDto {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    sortOrder: row.sortOrder,
    archived,
    ...(holders === undefined ? {} : { holders }),
  };
}

function slugify(name: string): string {
  return (
    name
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "pole"
  );
}

function translateDuplicate(err: unknown, message: string): Error {
  if ((err as { code?: string }).code === "23505") return new ConflictException(message);
  return err as Error;
}
