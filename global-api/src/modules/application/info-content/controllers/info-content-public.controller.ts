import { BadRequestException, Controller, Get, Param, ParseUUIDPipe } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { InfoContentService } from "../services/info-content.service";
import { INFO_COLLECTIONS, type InfoCollection } from "../dto/info-content.dto";

/** Validate the `:collection` path segment against the known slugs. */
function parseCollection(value: string): InfoCollection {
  if ((INFO_COLLECTIONS as readonly string[]).includes(value)) {
    return value as InfoCollection;
  }
  throw new BadRequestException(`Section inconnue (${INFO_COLLECTIONS.join(" | ")}).`);
}

/**
 * Student-facing info sections, powering the mobile menu cards + detail pages.
 * Read-only and published-only; one collection per route (avantages, guides,
 * international, chants).
 */
@ApiTags("application")
@ApiBearerAuth()
@Controller("application/info")
export class InfoContentPublicController {
  constructor(private readonly service: InfoContentService) {}

  @Get(":collection")
  @AllowStudents()
  @ApiOperation({ summary: "List published cards for a menu section" })
  list(@Param("collection") collection: string) {
    return this.service.listPublished(parseCollection(collection));
  }

  @Get(":collection/:id")
  @AllowStudents()
  @ApiOperation({ summary: "Get one published card (detail / deep link)" })
  findOne(@Param("collection") collection: string, @Param("id", ParseUUIDPipe) id: string) {
    return this.service.findPublishedById(parseCollection(collection), id);
  }
}
