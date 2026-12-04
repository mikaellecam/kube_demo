/**
 * A theme/category assigned to an A&C, as surfaced to the mobile directory.
 * `slug` is the stable filter key; `name` is the (renameable) display label.
 */
export interface CategoryRef {
  id: string;
  slug: string;
  name: string;
}

/**
 * Base A&C directory row owned by the organizations domain: identity only.
 * The application module (content) enriches it with the latest APPROVED profile
 * content (logo, description) and the org's themes for the mobile
 * "Assos & Clubs" page.
 *
 * `type` serves the BDI-facing consumers (the "Fiches appli" admin list, the
 * admin student-subscriptions view) and the app's subscriptions screens.
 * `status` is ARCHIVED for a dormant org, which stays listed so the app can
 * badge it "En sommeil" (GENERAL-203).
 */
export interface AcDirectoryBaseItem {
  id: string;
  name: string;
  slug: string;
  type: "CLUB" | "ASSOCIATION";
  status: "ACTIVE" | "ARCHIVED";
}
