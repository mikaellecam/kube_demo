import { Global, Module } from "@nestjs/common";
import { OrgMembershipsService } from "./services/org-memberships.service";

/**
 * Memberships module owns the `org_memberships` table (A&C roster rows +
 * named BDE officer roles). Marked @Global() so RostersService and the
 * students-merge path can inject it without explicit imports.
 */
@Global()
@Module({
  providers: [OrgMembershipsService],
  exports: [OrgMembershipsService],
})
export class MembershipsModule {}
