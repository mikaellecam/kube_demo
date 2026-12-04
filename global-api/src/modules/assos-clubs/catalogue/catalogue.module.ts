import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { OrgCatalogueController } from "./controllers/org-catalogue.controller";

/** The org catalogue and lifecycle, BDE side. Owns no tables. */
@Module({
  imports: [OrganizationsModule],
  controllers: [OrgCatalogueController],
})
export class CatalogueModule {}
