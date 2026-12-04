import { Controller, Get, Header, NotFoundException } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { Public } from "./decorators/public.decorator";
import { SkipRateLimit } from "@common/throttler/throttling";
import { assetLinksStatement, readAppLinkConfig } from "./app-link";

/**
 * Digital Asset Links, for Android App Link verification.
 *
 * Android fetches https://<domain>/.well-known/assetlinks.json when the app is
 * installed (and periodically after) to confirm that the domain vouches for the
 * package. Verification is what stops a malicious app claiming the same https
 * link and intercepting the OAuth callback — the whole reason the callback is
 * moving off the `bdi://` custom scheme.
 *
 * Necessarily public and unauthenticated: the verifier is Google Play Services,
 * which carries no session. It discloses nothing sensitive — the package name
 * ships in the APK and the certificate fingerprint is a public hash.
 *
 * NOTE: this route is deliberately OUTSIDE the global `/api` prefix (see the
 * `exclude` in main.ts). Android will only ever look at the exact path
 * `/.well-known/assetlinks.json`; it does not follow redirects and will not
 * find the file anywhere else.
 */
@ApiExcludeController()
@Controller(".well-known")
export class WellKnownController {
  @Get("assetlinks.json")
  @Public()
  @SkipRateLimit()
  @Header("Content-Type", "application/json")
  // Verification is periodic, so let it cache — but briefly, so rotating a
  // signing key does not leave a stale statement pinned for long.
  @Header("Cache-Control", "public, max-age=3600")
  assetLinks() {
    const config = readAppLinkConfig();
    if (!config) {
      // Not configured: no statement to make. A 404 is the correct answer, and
      // Android treats it as "this domain vouches for nobody".
      throw new NotFoundException();
    }
    return assetLinksStatement(config);
  }
}
