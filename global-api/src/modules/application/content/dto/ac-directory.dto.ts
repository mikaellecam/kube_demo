import type { CategoryRef } from "@modules/organizations/dto/ac-directory.dto";
import type { AcLinkKind } from "./app-submission.dto";

/**
 * One entry in the student-facing A&C directory (the mobile "Assos & Clubs"
 * page), exposed by `GET /api/associations-and-clubs`.
 *
 * The org identity (name, slug) comes from the organizations domain; `logoUrl`
 * and `shortDescription` come from the latest APPROVED AC_PROFILE submission
 * (null until an A&C has published a profile); `categories` are the org's themes
 * (the directory filter axis — replaces the old Club/Asso type on the directory
 * page). `type` is still sent for other screens (subscriptions onboarding /
 * settings) that show a Club/Asso subtitle; the directory page ignores it.
 * `status` is ARCHIVED for a dormant org: it stays listed, badged "En sommeil"
 * by the app (GENERAL-203). Only public fields.
 */
export interface AcDirectoryItem {
  id: string;
  name: string;
  slug: string;
  /** The org's themes — the mobile directory filter axis. */
  categories: CategoryRef[];
  /** Club vs Association — used by the subscriptions screens, not the directory page. */
  type: "CLUB" | "ASSOCIATION";
  /** ARCHIVED = dormant, waiting for a student to restart it. */
  status: "ACTIVE" | "ARCHIVED";
  logoUrl: string | null;
  shortDescription: string | null;
}

/**
 * One A&C as the public website sees it, from `GET /api/public/assos-clubs`
 * (`@Public()`, GENERAL-193). Deliberately its own shape rather than an extension
 * of `AcDirectoryItem`: this is an unauthenticated surface, so a field only
 * reaches it by being listed here and mapped in `AcDirectoryService.listPublic`.
 * Never members, roster, contact or account data.
 *
 * Card fields are null (links `[]`) until the org publishes its card. `mainText`
 * is null until it publishes its detail page, which is how the site decides
 * whether the org gets a page; `coverUrl` is null and `images` `[]` then too.
 * Image URLs are the stored relative `/api/...` paths, which the site resolves.
 * `status` is ARCHIVED for a dormant org, still listed (GENERAL-203).
 */
export interface PublicAcItem {
  slug: string;
  name: string;
  type: "CLUB" | "ASSOCIATION";
  status: "ACTIVE" | "ARCHIVED";
  themes: { slug: string; name: string }[];
  logoUrl: string | null;
  shortDescription: string | null;
  links: { kind: AcLinkKind; url: string }[];
  coverUrl: string | null;
  mainText: string | null;
  images: string[];
  /** ISO time of the org's latest section publish, null if it published neither. */
  publishedAt: string | null;
}

/**
 * Full detail for one A&C, exposed by `GET /api/associations-and-clubs/:idOrSlug`
 * and rendered as the mobile A&C detail page. Extends the directory card with the
 * detail-page content (carousel images + main text) from the latest APPROVED
 * AC_DETAIL submission — empty (`[]` / `""`) until the A&C has published a detail
 * page. Only public fields.
 */
export interface AcDirectoryDetail extends AcDirectoryItem {
  /** Carousel images (relative `/api/...` URLs), in display order. */
  images: string[];
  /** Free-form presentation text; the app splits paragraphs on blank lines. */
  mainText: string;
}
