import { Module } from "@nestjs/common";
import { OrganizationsService } from "./services/organizations.service";
import { SpendingEntitiesService } from "./services/spending-entities.service";
import { BdeInfoService } from "./services/bde-info.service";
import { AcCategoriesService } from "./services/ac-categories.service";
import { OrgCategoriesService } from "./services/org-categories.service";
import { AcMandatesService } from "./services/ac-mandates.service";
import { MyOrgController } from "./controllers/my-org.controller";
import { SpendingEntitiesController } from "./controllers/spending-entities.controller";
import { BdeInfoController } from "./controllers/bde-info.controller";
import { AcCategoriesController } from "./controllers/ac-categories.controller";
import { OrgCategoriesController } from "./controllers/org-categories.controller";
import { MyOrgMandatesController } from "./controllers/my-org-mandates.controller";

@Module({
  providers: [
    OrganizationsService,
    SpendingEntitiesService,
    BdeInfoService,
    AcCategoriesService,
    OrgCategoriesService,
    AcMandatesService,
  ],
  controllers: [
    MyOrgController,
    SpendingEntitiesController,
    BdeInfoController,
    AcCategoriesController,
    OrgCategoriesController,
    MyOrgMandatesController,
  ],
  exports: [
    OrganizationsService,
    SpendingEntitiesService,
    BdeInfoService,
    AcCategoriesService,
    OrgCategoriesService,
    AcMandatesService,
  ],
})
export class OrganizationsModule {}
