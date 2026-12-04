import { ForbiddenException, Injectable } from "@nestjs/common";
import {
  AuthGroup,
  GrantLevel,
  hasFullAccess,
  userHasGrant,
  type AuthenticatedUser,
} from "@common/auth/types";
import { StudentsService } from "@modules/students/services/students.service";
import { PermissionsService } from "@modules/permissions/services/permissions.service";
import { BdePoleMembersService } from "@modules/bde/services/bde-pole-members.service";
import type { InventoryAccess } from "../dto/inventory.dto";

export const INVENTORY_MODULE = "inventory";

const NO_ACCESS: InventoryAccess = { read: false, write: false, poleId: null };

/** One login of the person: what it may do, in the shape the grant check needs. */
export interface BdeLogin {
  groups: string[];
  fullAccess: boolean;
  grants: { module: string; level: GrantLevel }[];
}

/**
 * Whether any of the person's BDE logins may write the inventory: the BDI
 * group, the bureau full-access tier (a `bde` login with the flag), or the
 * `inventory` WRITE grant. Pure, so the rule is pinned without a database.
 */
export function loginsMayWrite(logins: BdeLogin[]): boolean {
  return logins.some(
    (l) =>
      l.groups.includes("bdi") ||
      (l.groups.includes("bde") && l.fullAccess) ||
      l.grants.some((g) => g.module === INVENTORY_MODULE && g.level === GrantLevel.WRITE),
  );
}

/**
 * The single answer to "may this login read or write the inventory?", used by
 * InventoryAccessGuard on every inventory route and surfaced on GET /api/me.
 *
 * Read: any current BDE member. Write: the `inventory` WRITE grant. Both are
 * asked of the PERSON, never the login alone, because a member's phone is
 * signed in with their student login, which holds no grants: GrantGuard on
 * these routes would refuse every phone. A&C accounts are refused outright
 * (they bypass GrantGuard, so nothing else would stop them).
 */
@Injectable()
export class InventoryAccessService {
  constructor(
    private readonly students: StudentsService,
    private readonly permissions: PermissionsService,
    private readonly poleMembers: BdePoleMembersService,
  ) {}

  /**
   * `studentId`: the person behind `user` when the caller already resolved it
   * (GET /api/me did). `undefined` means look it up, `null` means there is none.
   */
  async accessOf(user: AuthenticatedUser, studentId?: string | null): Promise<InventoryAccess> {
    if (user.group === AuthGroup.AC_ACCOUNT) return NO_ACCESS;
    const id = studentId === undefined ? await this.students.findIdByAuthUser(user.sub) : studentId;

    const [member, write, poleIds] = await Promise.all([
      hasFullAccess(user) || user.group === AuthGroup.BDE_STAFF
        ? true
        : id
          ? this.students.isBdeMember(id)
          : false,
      userHasGrant(user, INVENTORY_MODULE, GrantLevel.WRITE)
        ? true
        : id
          ? this.personMayWrite(id)
          : false,
      id ? this.poleMembers.currentPoleIdsOf(id) : Promise.resolve([]),
    ]);

    return { read: member || write, write, poleId: poleIds[0] ?? null };
  }

  async assert(user: AuthenticatedUser, level: GrantLevel): Promise<void> {
    const access = await this.accessOf(user);
    if (level === GrantLevel.WRITE ? access.write : access.read) return;
    throw new ForbiddenException({
      code: "INVENTORY_FORBIDDEN",
      message: access.read
        ? "Tu peux consulter l'inventaire mais pas le modifier. Demande le droit inventaire en écriture au bureau."
        : "L'inventaire est réservé aux membres du BDE.",
    });
  }

  private async personMayWrite(studentId: string): Promise<boolean> {
    const logins = await this.students.bdeLoginsOf(studentId);
    const withGrants = await Promise.all(
      logins.map(async (l) => ({
        groups: l.groups,
        fullAccess: l.fullAccess,
        grants: await this.permissions.loadGrantsForUser(l.userId),
      })),
    );
    return loginsMayWrite(withGrants);
  }
}
