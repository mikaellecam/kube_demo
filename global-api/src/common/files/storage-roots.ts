import * as path from "node:path";
import { envOptional, envOr } from "@common/config/env";

/**
 * Two storage roots, one bucket namespace.
 *
 * Treasury documents and image uploads sit on separate volumes because they are
 * backed up on completely different schedules: `/data/treasury` every fifteen
 * minutes and retained ten years for French association accounting obligations,
 * `/data/uploads` nightly and retained ninety days. While they shared one volume
 * treasury inherited the nightly cadence, which lost the tight RPO on exactly
 * the data that matters most. See Documentation/backup-architecture.md, §7.
 *
 * Every path the database stores is relative to its bucket (`odr/ODR-0001.pdf`,
 * `ndf/<reportId>/<uuid>.pdf`) and never names a root. That is what let the
 * volumes be split without rewriting a single row: the root is derived from the
 * leading segment at read time.
 */

/** Financial or legally retained documents. Ten-year retention. */
export const TREASURY_BUCKETS = [
  "ndf",
  "transactions",
  "treasury-requests",
  "odr",
  "statements",
  "mandate",
  // A&C documents: signed charters, statuts, bilans, procès verbaux. Treasury,
  // not uploads, because these are the association paperwork French law expects
  // to be producible years later, and the ninety-day tier would quietly make a
  // charter lost in 2031 unrecoverable.
  "ac-documents",
  // Event project documents (GENERAL-165): contracts, venue agreements,
  // insurance certificates, quotes. The BDE may have to produce them years
  // later, like the A&C paperwork, so not the ninety-day uploads tier.
  "event-projects",
] as const;

/** Regenerable media served through the public image routes. */
export const IMAGE_BUCKETS = [
  "ac-logos",
  "coloc-logos",
  "bde-team",
  "events",
  "feed",
  "info-content",
  // Item photos of the BDE inventory. Private: served only through the
  // authenticated /inventory/photos route, never a public image route.
  "inventory",
  "partners",
  "places",
] as const;

export type TreasuryBucket = (typeof TREASURY_BUCKETS)[number];
export type ImageBucket = (typeof IMAGE_BUCKETS)[number];

/**
 * A bucket name, optionally with a per-entity subdirectory (`ndf/<reportId>`).
 *
 * Typed rather than `string` so that adding a seventh upload surface fails
 * `tsc` at its call site until somebody classifies it above. A new bucket that
 * silently fell through to the uploads root would put justificatifs on the
 * nightly ninety-day schedule, and nothing at runtime would ever say so.
 */
export type Bucket =
  | TreasuryBucket
  | ImageBucket
  | `${TreasuryBucket}/${string}`
  | `${ImageBucket}/${string}`;

export type StorageClass = "treasury" | "uploads";

const TREASURY: ReadonlySet<string> = new Set(TREASURY_BUCKETS);
const IMAGES: ReadonlySet<string> = new Set(IMAGE_BUCKETS);

/**
 * Which root a bucket or bucket-relative path belongs to, or `undefined` when
 * the leading segment names no known bucket.
 *
 * Both separators are split on. A stored path is always POSIX, but a
 * request-supplied one may carry `\`, which is an ordinary filename character
 * on Linux and must not be mistaken for part of a bucket name.
 */
export function classify(bucketOrPath: string): StorageClass | undefined {
  const first = bucketOrPath.split(/[\\/]/)[0] ?? "";
  if (TREASURY.has(first)) return "treasury";
  if (IMAGES.has(first)) return "uploads";
  return undefined;
}

export interface StorageRoots {
  readonly uploads: string;
  readonly treasury: string;
}

/**
 * Absolute roots for both volumes.
 *
 * `TREASURY_DIR` is REQUIRED in production and the process refuses to boot
 * without it, matching FIELD_ENCRYPTION_KEY and MEMBER_CARD_TOKEN_SECRET. The
 * alternative is worse than a crash: an unset value would write justificatifs
 * and ODR PDFs into the container's own filesystem, outside every mounted
 * volume, where they are backed up by nothing and vanish with the next deploy.
 *
 * Outside production it falls back to `./treasury` so that local development
 * exercises the same two-root layout as the deployed environments.
 */
export function resolveStorageRoots(): StorageRoots {
  const uploads = path.resolve(envOr("UPLOAD_DIR", "./uploads"));
  const treasury = envOptional("TREASURY_DIR");

  if (!treasury) {
    if (envOr("NODE_ENV", "production") === "production") {
      throw new Error(
        "TREASURY_DIR is required. It is the mount point of the treasury " +
          "document volume, which is backed up on a different schedule to " +
          "UPLOAD_DIR. See Documentation/backup-architecture.md.",
      );
    }
    return { uploads, treasury: path.resolve("./treasury") };
  }

  return { uploads, treasury: path.resolve(treasury) };
}
