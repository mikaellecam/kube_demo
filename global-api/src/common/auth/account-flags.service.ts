import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { user as userTable } from "./entities/user.schema";
import { AuthGroup, resolveAuthGroup } from "./types";

/** One login whose "Accès complet (bureau)" switch was just changed. */
export interface FullAccessChange {
  userId: string;
  email: string;
  fullAccess: boolean;
}

/**
 * Writes the app-owned flags on the `user` row.
 *
 * Lives here, not in PermissionsService, because `user` is owned by
 * common/auth (architecture rule 1: only the owning module writes its table).
 * PermissionsService may keep READING it for the admin list.
 *
 * Today that is one flag: `fullAccess`, the "Accès complet (bureau)" tier that
 * gives the BDE président / VP / secrétaire BDI-equivalent access without the
 * Authentik `bdi` group, which is is_superuser there.
 */
@Injectable()
export class AccountFlagsService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /**
   * Grant or revoke "Accès complet (bureau)" on one login.
   *
   * Only a login resolving to BDE_STAFF may hold it, and each refusal below is
   * load-bearing rather than tidy:
   *
   * - **BDI** is refused because setting it there is a no-op today and an
   *   escalation at passation: remove them from the `bdi` group and they keep
   *   owner-equivalent access, with nothing in the UI saying why.
   * - **A&C** is refused because that login is a credential shared across a club
   *   bureau, and the flag would put it in the BDI branch of every org-scoping
   *   helper, letting one club read and write every other club's data.
   * - **students / no recognised group** cannot reach the dashboard at all, so a
   *   flag there is only a trap for a later group change.
   *
   * `isRoleAccount` is deliberately NOT a criterion: it answers "may this login
   * attach to a students row", which is orthogonal to authority (`bdi@` is a
   * role account with full authority), and the group check above already
   * excludes every role account that exists.
   *
   * `hasFullAccess()` re-checks the group at request time, so a row written
   * around this method (by SQL, say) is inert. Keep both halves.
   */
  async setFullAccess(userId: string, enabled: boolean): Promise<FullAccessChange> {
    const [target] = await this.db
      .select({
        id: userTable.id,
        email: userTable.email,
        groups: userTable.groups,
      })
      .from(userTable)
      .where(eq(userTable.id, userId))
      .limit(1);
    if (!target) throw new NotFoundException("Compte introuvable.");

    const group = resolveAuthGroup(target.groups ?? []);
    if (group === AuthGroup.BDI) {
      throw new BadRequestException("Ce compte est déjà dans le groupe bdi et a tous les accès.");
    }
    if (group === AuthGroup.AC_ACCOUNT) {
      throw new BadRequestException(
        "Un compte de service A&C ne peut pas recevoir l'accès complet.",
      );
    }
    if (group !== AuthGroup.BDE_STAFF) {
      throw new BadRequestException("Ce compte n'est pas un compte du staff BDE.");
    }

    await this.db.update(userTable).set({ fullAccess: enabled }).where(eq(userTable.id, target.id));

    return { userId: target.id, email: target.email, fullAccess: enabled };
  }

  /**
   * Clear every "Accès complet (bureau)" switch. Called by the annual
   * permissions reset at BDI passation: the tier sits strictly above the module
   * grant matrix, so a reset that wiped twelve grants and left three logins
   * holding more authority than any grant can express would be worse than
   * useless, and worse precisely about the bureau whose mandate just ended.
   *
   * Returns the cleared emails so the audit entry stays readable a year later,
   * when the Authentik ids mean nothing to anyone.
   */
  async clearAllFullAccess(): Promise<{ userId: string; email: string }[]> {
    const rows = await this.db
      .update(userTable)
      .set({ fullAccess: false })
      .where(eq(userTable.fullAccess, true))
      .returning({ userId: userTable.id, email: userTable.email });
    return rows;
  }
}
