import { Module } from "@nestjs/common";
import { RostersModule } from "@modules/rosters/rosters.module";
import { AcStructureModule } from "@modules/ac-structure/ac-structure.module";
import { AcRostersAdminController } from "./controllers/ac-rosters-admin.controller";

/**
 * BDE-side roster administration. Owns no tables: `org_memberships` stays with
 * modules/memberships, `ac_roles` / `ac_poles` / `ac_member_roles` with
 * modules/ac-structure, and this calls their services like the club's own
 * controllers do. The structure side is READ only here.
 */
@Module({
  imports: [RostersModule, AcStructureModule],
  controllers: [AcRostersAdminController],
})
export class AcRostersAdminModule {}
