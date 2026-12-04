import { Module } from "@nestjs/common";
import { OrganizationsModule } from "@modules/organizations/organizations.module";
import { ContentModule } from "@modules/application/content/content.module";
import { PlacesService } from "./services/places.service";
import { PlaceCategoriesService } from "./services/place-categories.service";
import { CampusBuildingsService } from "./services/campus-buildings.service";
import { CampusTilesService } from "./services/campus-tiles.service";
import { CartePublicController } from "./controllers/carte-public.controller";
import { PlaceImagesController } from "./controllers/place-images.controller";
import { MyPlaceController } from "./controllers/my-place.controller";
import { PlacesAdminController } from "./controllers/places-admin.controller";
import { PlaceCategoriesController } from "./controllers/place-categories.controller";
import { BuildingsAdminController } from "./controllers/buildings-admin.controller";
import { TilesController } from "./controllers/tiles.controller";

/**
 * Carte (campus map): owns `places`, `place_categories`, `place_category_links`.
 * Serves the student map feed, the A&C self-location (immediate/unmoderated), the
 * BDI place + category admin, and the public marker-image route. Imports
 * OrganizationsModule (org identity for A&C pins) and ContentModule (the live
 * AC_PROFILE fiche) — A&C markers reuse the org's fiche logo + short description.
 */
@Module({
  imports: [OrganizationsModule, ContentModule],
  providers: [PlacesService, PlaceCategoriesService, CampusBuildingsService, CampusTilesService],
  controllers: [
    CartePublicController,
    PlaceCategoriesController,
    PlacesAdminController,
    MyPlaceController,
    PlaceImagesController,
    BuildingsAdminController,
    TilesController,
  ],
  // CampusTilesService is exported so SettingsModule can validate a BDE-authored
  // map viewport against the basemap's real extent (bounds ⊆ tiles).
  exports: [PlacesService, CampusTilesService],
})
export class CarteModule {}
