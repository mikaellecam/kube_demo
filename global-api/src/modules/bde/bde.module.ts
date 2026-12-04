import { Module } from "@nestjs/common";
import { BdePolesService } from "./services/bde-poles.service";
import { BdeRolesService } from "./services/bde-roles.service";
import { BdePoleMembersService } from "./services/bde-pole-members.service";
import { BdeTeamService } from "./services/bde-team.service";
import { BdePolesController } from "./controllers/bde-poles.controller";
import { BdeRolesController } from "./controllers/bde-roles.controller";
import { BdeTeamAdminController } from "./controllers/bde-team-admin.controller";
import { BdeTeamPublicController } from "./controllers/bde-team-public.controller";
import { BdeTeamImagesController } from "./controllers/bde-team-images.controller";
import { OrganizationsModule } from "@modules/organizations/organizations.module";

@Module({
  imports: [OrganizationsModule],
  providers: [BdePolesService, BdeRolesService, BdePoleMembersService, BdeTeamService],
  controllers: [
    BdePolesController,
    BdeRolesController,
    BdeTeamAdminController,
    BdeTeamPublicController,
    BdeTeamImagesController,
  ],
  exports: [BdePolesService, BdeRolesService, BdePoleMembersService],
})
export class BdeModule {}
