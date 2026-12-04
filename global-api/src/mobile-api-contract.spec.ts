import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const SRC = __dirname;

/**
 * The routes the published mobile app calls.
 *
 * A shipped app cannot be patched in lockstep with the API: an install from the
 * store keeps calling these paths until every user updates, and an OTA bundle
 * only moves the JS, never the store build's floor. So any route in this list is
 * part of a public contract, and moving or renaming one is a breaking change
 * dressed up as a refactor.
 *
 * This list is hand-maintained and mirrors `mobile/src`. It is deliberately
 * verb-and-path only: it does not check payload shape (see the /api/me schema
 * skew note in the mobile repo for that failure mode), just that the route still
 * exists and is still wired into a module.
 *
 * Adding a route here is cheap. Removing one requires knowing that no store
 * build in the wild still calls it.
 */
const MOBILE_ROUTES = [
  // Identity and account
  "GET /me",
  "DELETE /me",
  "POST /me/onboarding",
  "GET /me/onboarding/filieres",
  "PATCH /me/profile",
  "POST /me/problem-reports",
  "POST /me/link-confirm",
  // Subscriptions and notifications
  "GET /me/subscriptions",
  "PUT /me/subscriptions",
  "POST /me/subscriptions",
  "DELETE /me/subscriptions/:orgId",
  "GET /me/notification-preferences",
  "PUT /me/notification-preferences",
  "POST /me/push-tokens",
  "DELETE /me/push-tokens",
  // Assos & Clubs directory. The read model behind the mobile "Assos & Clubs"
  // tab: active CLUB/ASSOCIATION orgs joined to their latest APPROVED fiche.
  "GET /associations-and-clubs",
  "GET /associations-and-clubs/:idOrSlug",
  "GET /application/ac-logos/:filename",
  // Editorial content
  "GET /application/info/:collection",
  "GET /application/info/:collection/:id",
  "GET /application/info-content-images/:filename",
  "GET /application/team",
  "GET /application/team-images/:filename",
  // Partenaires. The list is caller-dependent (a cotisants-only partner comes
  // back with its codes blanked), so this route must stay authed.
  "GET /application/partners",
  "GET /application/partners/categories",
  "GET /application/partner-images/:filename",
  "GET /application/contacts",
  // Feed
  "GET /feed/public",
  "GET /feed/public/:id",
  "GET /feed/images/:filename",
  // Events
  "GET /events/public",
  "GET /events/public/:id",
  "GET /events/public/registrations/mine",
  "POST /events/public/:id/register",
  "DELETE /events/public/:id/register",
  "GET /events/images/:filename",
  // The réunions of the student's own assos and clubs, shown in the EDT.
  "GET /me/meetings",
  // Campus map
  "GET /carte/places",
  "GET /carte/places/:id",
  "GET /carte/places/categories",
  "GET /carte/buildings",
  "GET /carte/place-images/:filename",
  "GET /carte/tiles/:z/:x/:y",
  // Member card
  "GET /member-card/token",
  "POST /member-card/scan",
  // Misc
  "GET /legal",
  "GET /legal/:slug",
  "GET /settings",
  "GET /cotisation/renewal",
] as const;

interface Route {
  key: string;
  file: string;
  className: string;
}

function controllerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return controllerFiles(full);
    return entry.name.endsWith(".controller.ts") ? [full] : [];
  });
}

/** Resolve every declared route the way Nest composes prefix + path. */
function declaredRoutes(): Route[] {
  const routes: Route[] = [];
  for (const file of controllerFiles(SRC)) {
    const src = readFileSync(file, "utf8");
    const classAt = /^export (?:abstract )?class (\w+)/m.exec(src);
    if (!classAt) continue;
    const header = src.slice(0, classAt.index);
    const body = src.slice(classAt.index);

    // The last @Controller before `export class` is this class's prefix.
    const prefix = [...header.matchAll(/@Controller\(\s*(?:"([^"]*)")?\s*\)/g)].at(-1)?.[1] ?? "";

    for (const [, verb, path] of body.matchAll(
      /^\s*@(Get|Post|Put|Patch|Delete)\(\s*(?:"([^"]*)")?/gm,
    )) {
      const full = [prefix, path].filter(Boolean).join("/");
      routes.push({
        key: `${verb.toUpperCase()} /${full}`,
        file: file.slice(SRC.length + 1),
        className: classAt[1],
      });
    }
  }
  return routes;
}

describe("mobile API contract", () => {
  const routes = declaredRoutes();
  const byKey = new Map(routes.map((r) => [r.key, r]));

  it("still declares every route the published app calls", () => {
    const missing = MOBILE_ROUTES.filter((route) => !byKey.has(route));
    // A miss here means a store build in the wild now gets a 404. If the route
    // genuinely moved, the old path has to keep serving until that build is gone.
    expect(missing).toEqual([]);
  });

  it("keeps every mobile-facing controller registered in a module", () => {
    // Declaring a route is not enough: a controller dropped from a module's
    // `controllers` array vanishes from the router with no compile error. That is
    // the exact hazard when trimming a module during a refactor.
    const registered = new Set<string>();
    const moduleFiles = (function walk(dir: string): string[] {
      return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) return walk(full);
        return entry.name.endsWith(".module.ts") ? [full] : [];
      });
    })(SRC);

    for (const file of moduleFiles) {
      const src = readFileSync(file, "utf8");
      for (const [, list] of src.matchAll(/controllers:\s*\[([^\]]*)\]/gs)) {
        for (const name of list.matchAll(/\b([A-Z]\w*Controller)\b/g)) registered.add(name[1]);
      }
    }

    const orphaned = [
      ...new Set(
        MOBILE_ROUTES.map((route) => byKey.get(route)).filter(
          (r): r is Route => r !== undefined && !registered.has(r.className),
        ),
      ),
    ].map((r) => `${r.className} (${r.file})`);

    expect(orphaned).toEqual([]);
  });
});
