import { Controller, Get, Param, ParseUUIDPipe, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowStudents } from "@common/auth/decorators/allow-students.decorator";
import { FeedService } from "../services/feed.service";
import { FeedQueryDto } from "../dto/feed-post.dto";

/**
 * Student-facing news feed (mobile). Approved posts only, pins first then newest,
 * offset-paginated for infinite scroll. This contract is frozen — the mobile UI
 * builds against it. Open to students via `@AllowStudents()`.
 */
@ApiTags("feed / public")
@ApiBearerAuth()
@Controller("feed/public")
export class FeedPublicController {
  constructor(private readonly feed: FeedService) {}

  @Get()
  @AllowStudents()
  @ApiOperation({ summary: "The global news timeline (pinned first, then newest)" })
  list(@Query() query: FeedQueryDto) {
    return this.feed.listPublic(query);
  }

  @Get(":id")
  @AllowStudents()
  @ApiOperation({ summary: "A single post (detail / share cold-start)" })
  detail(@Param("id", ParseUUIDPipe) id: string) {
    return this.feed.findPublic(id);
  }
}
