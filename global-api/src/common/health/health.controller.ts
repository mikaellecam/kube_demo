import { Controller, Get, Inject, ServiceUnavailableException } from "@nestjs/common";
import { ApiTags, ApiOperation, ApiResponse } from "@nestjs/swagger";
import { sql } from "drizzle-orm";
import { Public } from "@common/auth/decorators/public.decorator";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";

/**
 * Liveness + readiness probe. Mounted under the global `api` prefix, so the
 * real path is `/api/health` — that is what the Dockerfile HEALTHCHECK must
 * hit (a probe on `/health` 404s and marks the container permanently
 * unhealthy).
 */
@ApiTags("Health")
@Controller("health")
export class HealthController {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  @Public()
  @Get()
  @ApiOperation({ summary: "Health check (includes a database probe)" })
  @ApiResponse({ status: 200, description: "API and database are reachable" })
  @ApiResponse({ status: 503, description: "Database is unreachable" })
  async check() {
    try {
      await this.db.execute(sql`select 1`);
    } catch {
      // Deliberately opaque: this endpoint is unauthenticated, so it must not
      // leak connection strings or driver internals. The cause is in the logs.
      throw new ServiceUnavailableException({ status: "error", database: "unreachable" });
    }
    return { status: "ok", database: "ok" };
  }
}
