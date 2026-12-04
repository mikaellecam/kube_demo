import { Controller, Get, Redirect } from "@nestjs/common";
import { ApiExcludeEndpoint, ApiTags } from "@nestjs/swagger";
import { Public } from "./decorators/public.decorator";
import { enrollmentFlowUrl } from "./enrollment-url";

/**
 * `GET /api/enroll` — a redirect to Authentik's student enrollment flow.
 *
 * A one-line indirection that earns its place by keeping Authentik's address out
 * of the clients. The dashboard resolves everything environment-specific from a
 * hand-mounted `config.json`, and the mobile app bakes its config at build time;
 * putting the flow URL in either means a second place to get an environment
 * wrong, and in mobile's case a store release to correct it. Here it is derived
 * from `AUTHENTIK_ISSUER`, which every environment already sets correctly
 * because nothing works without it.
 *
 * NOT mounted under `/api/auth/`. Those routes are terminal Express middleware
 * ahead of the Nest router, so a controller there is never reached.
 */
@ApiTags("auth")
@Controller("enroll")
export class EnrollmentController {
  @Get()
  @Public()
  // Public by necessity: the caller is someone who does not have an account yet.
  // Nothing is disclosed that the login page does not already show.
  @Redirect()
  @ApiExcludeEndpoint()
  enroll(): { url: string; statusCode: number } {
    // 302, not 301: a permanent redirect would be cached by the browser and
    // survive a change of Authentik host, which is exactly the thing this
    // endpoint exists to keep changeable.
    return { url: enrollmentFlowUrl(), statusCode: 302 };
  }
}
