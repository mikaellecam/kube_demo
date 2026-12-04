import { Inject, Injectable } from "@nestjs/common";
import { and, arrayContains, inArray, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { user as userTable } from "./entities/user.schema";

/** One A&C service-account login bound to an org. */
export interface OrgServiceAccount {
  id: string;
  email: string;
  name: string;
}

/**
 * Reads which A&C service accounts are bound to which organization.
 *
 * The binding is a single denormalized column, `user.orgId`, mirrored from
 * Authentik's `org_id` attribute on every sign-in. Nothing enforces 1:1: an org
 * can have zero accounts (nobody provisioned it) or several (a stale account
 * left behind at passation). Both are real states the BDE has to fix in
 * Authentik, so the count is surfaced rather than assumed, and callers should
 * treat anything other than exactly 1 as needing attention.
 */
@Injectable()
export class ServiceAccountsService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /** Bound A&C service accounts per org, batched. */
  async listByOrg(orgIds: string[]): Promise<Map<string, OrgServiceAccount[]>> {
    const map = new Map<string, OrgServiceAccount[]>();
    if (orgIds.length === 0) return map;
    const rows = await this.db
      .select({
        id: userTable.id,
        email: userTable.email,
        name: userTable.name,
        orgId: userTable.orgId,
      })
      .from(userTable)
      .where(
        and(
          inArray(userTable.orgId, orgIds),
          arrayContains(userTable.groups, ["a&c-account"]),
          // A disabled login still exists in Authentik but cannot sign in, so it
          // does not count as the org having a working account.
          isNull(userTable.disabledAt),
        ),
      );
    for (const row of rows) {
      if (!row.orgId) continue;
      const list = map.get(row.orgId) ?? [];
      list.push({ id: row.id, email: row.email, name: row.name });
      map.set(row.orgId, list);
    }
    return map;
  }
}
