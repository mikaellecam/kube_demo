import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { AcCategoriesAdminController } from "./controllers/ac-categories-admin.controller";

/** Theme-catalogue curation. Owns no tables: `ac_categories` stays with organizations. */
@Module({
  imports: [OrganizationsModule],
  controllers: [AcCategoriesAdminController],
})
export class AcCategoriesAdminModule {}
