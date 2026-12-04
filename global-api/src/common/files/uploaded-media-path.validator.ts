import { applyDecorators } from "@nestjs/common";
import { Transform } from "class-transformer";
import { Matches } from "class-validator";

/**
 * A path this API actually minted: `/api/<segments>/<uuid>.<ext>`.
 *
 * Every upload endpoint returns exactly this shape — e.g.
 * `/api/events/images/<uuid>.webp`, `/api/application/ac-logos/<uuid>.png` — so
 * anything else was never stored by us.
 */
const UPLOADED_MEDIA_PATH =
  /^\/api\/[a-z0-9-]+(?:\/[a-z0-9-]+)*\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpe?g|webp|gif)$/;

/**
 * Constrain a media field to a path one of this API's upload endpoints returned.
 *
 * Media fields were validated only as `@IsString() @MaxLength(500)`, so any
 * absolute URL was accepted — and both clients pass absolute values straight
 * through to the renderer (`mediaUri` returns the string unchanged when it starts
 * with "http"; `fileUrl` does the same for `https?://`).
 *
 * That made the BDE's moderation gate advisory rather than binding. An A&C could
 * submit a fiche whose logo pointed at a host it controlled, get it approved on
 * the strength of what the moderator saw, then change what that URL served —
 * publishing arbitrary imagery to every student with no in-product signal and no
 * takedown short of deleting the post. The upload pipeline's magic-byte sniffing
 * and on-disk immutability, which are what make an approved image trustworthy,
 * were simply bypassed.
 *
 * It also turned every fiche, map pin and feed render into a third-party beacon,
 * delivering each student's IP and User-Agent to a host outside the platform —
 * a transfer the privacy policy does not cover, downgraded to cleartext whenever
 * the value was `http://`.
 *
 * Validating the shape means the BDE approves bytes, not a promise.
 *
 * `""` is the clear signal (GENERAL-124): the dashboard's forms send it when the
 * image was removed or never set, and every field carrying this decorator is
 * optional. It is turned into `null` before validation, so `@IsOptional()` skips
 * the field and every service, `?? null` and `|| null` alike, stores null rather
 * than an empty string. Anything non-empty still has to be a path we minted.
 * Relies on the global ValidationPipe's `transform: true` (main.ts).
 */
export function IsUploadedMediaPath(): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) => (value === "" ? null : value)),
    Matches(UPLOADED_MEDIA_PATH, {
      message:
        "$property must be an uploaded media path returned by this API " +
        "(/api/.../<uuid>.<png|jpg|webp|gif>), not an external URL.",
    }),
  );
}

/**
 * `{ each: true }` variant, for arrays of media paths such as a carousel.
 *
 * Deliberately has no `""` escape: an empty array already says "no images", so an
 * empty entry inside one means nothing and would render as a broken slide.
 */
export function IsUploadedMediaPathEach(): PropertyDecorator {
  return applyDecorators(
    Matches(UPLOADED_MEDIA_PATH, {
      each: true,
      message:
        "each $property entry must be an uploaded media path returned by this API " +
        "(/api/.../<uuid>.<png|jpg|webp|gif>), not an external URL.",
    }),
  );
}

/** Exported for tests and for any non-DTO call site that needs the same check. */
export const isUploadedMediaPath = (value: string): boolean => UPLOADED_MEDIA_PATH.test(value);
