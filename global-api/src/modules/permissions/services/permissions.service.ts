import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { GrantLevel, type PermissionGrant } from "@common/auth/types";
import { permissionGrants } from "../entities/permission-grant.schema";
import { user as userTable } from "@common/auth/entities/user.schema";
import { students } from "@modules/students/entities/student.schema";
import { studentIdentities } from "@modules/students/entities/student-identity.schema";
import { UpsertGrantDto } from "../dto/permission.dto";

export interface UserWithGrants {
  id: string;
  name: string;
  email: string;
  groups: string[];
  orgId: string | null;
  /**
   * This login is a position, not a person (`bdi@`, the shared A&C bureau
   * accounts). Surfaced so the table can say so: it is the only screen that
   * lists these accounts, and the flag decides whether the login may ever be
   * attached to a student record.
   */
  isRoleAccount: boolean;
  /**
   * "Accès complet (bureau)": app-side BDI-equivalent access, toggled from this
   * very screen. Raw, as stored. It is only honoured for a BDE_STAFF login
   * (see hasFullAccess), so the UI shows the switch on those rows only.
   */
  fullAccess: boolean;
  grants: PermissionGrant[];
  /**
   * The human this login belongs to, when one is linked. A BDE member holds two
   * or three logins, so without this the admin table reads as several unrelated
   * accounts. Grants stay per-login — this only lets the UI say which rows are
   * the same person.
   */
  person: { id: string; firstName: string; lastName: string } | null;
}

@Injectable()
export class PermissionsService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /**
   * Load the current grants for a single user. Returns an empty array when
   * the user has none. Used by SessionGuard on every request.
   */
  async loadGrantsForUser(userId: string): Promise<PermissionGrant[]> {
    const rows = await this.db
      .select({ module: permissionGrants.module, level: permissionGrants.level })
      .from(permissionGrants)
      .where(eq(permissionGrants.userId, userId));
    return rows.map((r) => ({ module: r.module, level: r.level as GrantLevel }));
  }

  /**
   * List every user with their grants. Used by the BDI permissions admin page.
   */
  async listUsers(): Promise<UserWithGrants[]> {
    const users = await this.db
      .select({
        id: userTable.id,
        name: userTable.name,
        email: userTable.email,
        groups: userTable.groups,
        orgId: userTable.orgId,
        isRoleAccount: userTable.isRoleAccount,
        fullAccess: userTable.fullAccess,
      })
      .from(userTable)
      .orderBy(desc(userTable.createdAt));

    if (users.length === 0) return [];

    const allGrants = await this.db
      .select()
      .from(permissionGrants)
      .where(
        inArray(
          permissionGrants.userId,
          users.map((u) => u.id),
        ),
      );

    const identityRows = await this.db
      .select({
        userId: studentIdentities.userId,
        id: students.id,
        firstName: students.firstName,
        lastName: students.lastName,
      })
      .from(studentIdentities)
      .innerJoin(students, eq(students.id, studentIdentities.studentId))
      .where(
        and(
          inArray(
            studentIdentities.userId,
            users.map((u) => u.id),
          ),
          isNull(studentIdentities.revokedAt),
          isNull(students.archivedAt),
        ),
      );
    const personByUser = new Map(
      identityRows.map((r) => [
        r.userId,
        { id: r.id, firstName: r.firstName, lastName: r.lastName },
      ]),
    );

    const byUser = new Map<string, PermissionGrant[]>();
    for (const g of allGrants) {
      const list = byUser.get(g.userId) ?? [];
      list.push({ module: g.module, level: g.level as GrantLevel });
      byUser.set(g.userId, list);
    }

    return users.map((u) => ({
      ...u,
      // Defensive: rows written before the sign-in path deduped can still hold
      // repeated groups, and this table is the one place they are rendered raw.
      groups: [...new Set(u.groups ?? [])],
      grants: byUser.get(u.id) ?? [],
      person: personByUser.get(u.id) ?? null,
    }));
  }

  async upsertGrant(dto: UpsertGrantDto, grantedBy: string): Promise<PermissionGrant> {
    // Confirm the user exists.
    const [u] = await this.db
      .select({ id: userTable.id })
      .from(userTable)
      .where(eq(userTable.id, dto.userId))
      .limit(1);
    if (!u) throw new NotFoundException(`User ${dto.userId} not found`);

    await this.db
      .insert(permissionGrants)
      .values({
        userId: dto.userId,
        module: dto.module,
        level: dto.level,
        grantedBy,
      })
      .onConflictDoUpdate({
        target: [permissionGrants.userId, permissionGrants.module],
        set: { level: dto.level, grantedBy, grantedAt: new Date() },
      });

    return { module: dto.module, level: dto.level };
  }

  async revokeGrant(userId: string, module: string): Promise<void> {
    await this.db
      .delete(permissionGrants)
      .where(and(eq(permissionGrants.userId, userId), eq(permissionGrants.module, module)));
  }

  /**
   * The annual reset (V0 §4.5): wipe every grant. Audit log entry written by
   * the controller layer.
   */
  async resetAll(): Promise<{ deleted: number }> {
    const rows = await this.db.delete(permissionGrants).returning({ id: permissionGrants.id });
    return { deleted: rows.length };
  }
}
