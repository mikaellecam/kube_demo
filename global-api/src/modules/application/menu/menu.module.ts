import { Module } from "@nestjs/common";
import { MenuService } from "./services/menu.service";
import { MenuAdminController } from "./controllers/menu-admin.controller";
import { MenuPublicController } from "./controllers/menu-public.controller";

/**
 * Menu: owns `app_menu_items` — the mobile app's entry points (services hub
 * tiles, Profil rows). Lets the BDE pull, rename, reorder or add an entrance
 * from the dashboard instead of shipping an OTA update. Immediate authoring
 * (the `application` grant) plus a student-facing read.
 */
@Module({
  providers: [MenuService],
  controllers: [MenuAdminController, MenuPublicController],
  exports: [MenuService],
})
export class MenuModule {}
