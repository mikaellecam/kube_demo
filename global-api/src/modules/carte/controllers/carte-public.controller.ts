import { Controller, Get, Param, ParseUUIDPipe } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { PlacesService } from "../services/places.service";
import { PlaceCategoriesService } from "../services/place-categories.service";
import { CampusBuildingsService } from "../services/campus-buildings.service";

/**
 * Student-facing campus map, powering the mobile "Carte" screen. Read-only:
 * every visible marker (BDI places + A&C locations, the latter enriched with the
 * org's live fiche) plus the active category list (the filter chips).
 */
@ApiTags("carte")
@ApiBearerAuth()
@Controller("carte")
export class CartePublicController {
  constructor(
    private readonly places: PlacesService,
    private readonly categories: PlaceCategoriesService,
    private readonly buildings: CampusBuildingsService,
  ) {}

  @Get("places")
  @AllowStudents()
  @ApiOperation({ summary: "List visible campus markers for the mobile map" })
  listPlaces() {
    return this.places.listPublic();
  }

  @Get("buildings")
  @AllowStudents()
  @ApiOperation({ summary: "Campus building footprints + highlight category (GeoJSON)" })
  listBuildings() {
    return this.buildings.listPublic();
  }

  // Fixed segment declared before the parameterized route below (ParseUUIDPipe trap).
  @Get("places/categories")
  @AllowStudents()
  @ApiOperation({ summary: "List active place categories (the map filter chips)" })
  listCategories() {
    return this.categories.list();
  }

  @Get("places/:id")
  @AllowStudents()
  @ApiOperation({ summary: "Get one visible place (deep link)" })
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.places.findPublicById(id);
  }
}
