/**
 * Fetches the campus building footprints (within the UPHF / INSA Mont-Houy
 * grounds, OSM way 1370399816) from Overpass and writes them as GeoJSON to
 * scripts/campus-buildings.geojson. The generate-map-style.mjs script inlines
 * this as a highlighted (brand-red) building layer on the campus map.
 *
 *   node scripts/build-campus-buildings.mjs
 *
 * Each feature carries the OSM `name` + a coarse `category` so specific
 * buildings can later be recolored (e.g. the plan's blue "lieux d'utilité")
 * without re-fetching. See docs/carte-map-tiles.md.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(here, "campus-buildings.geojson");

const CAMPUS_WAY = 1370399816; // OSM: UPHF / INSA Hauts-de-France Mont-Houy grounds
const ENDPOINT = "https://overpass-api.de/api/interpreter";
const QUERY = `[out:json][timeout:60];
way(${CAMPUS_WAY}); map_to_area->.c;
( way[building](area.c); );
out tags geom;`;

/** Coarse category from OSM tags (best-effort; not the plan's curated INSA/utility split). */
function category(t) {
  if (t.leisure === "sports_centre" || t.building === "sports" || t.sport) return "sport";
  if (["restaurant", "cafe", "fast_food", "food_court", "bar"].includes(t.amenity)) return "food";
  if (["dormitory", "apartments", "residential", "house"].includes(t.building)) return "housing";
  if (["service", "garage", "garages", "parking", "shed"].includes(t.building)) return "service";
  return "academic";
}

const res = await fetch(ENDPOINT, {
  method: "POST",
  headers: {
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
    "User-Agent": "bde-insa-carte/1.0 (campus map)",
  },
  body: "data=" + encodeURIComponent(QUERY),
});
if (!res.ok) throw new Error(`Overpass ${res.status}: ${await res.text()}`);
const data = await res.json();

const features = [];
for (const el of data.elements ?? []) {
  if (el.type !== "way" || !Array.isArray(el.geometry)) continue;
  const ring = el.geometry.map((p) => [p.lon, p.lat]);
  if (ring.length < 4) continue;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push(first);
  const t = el.tags ?? {};
  features.push({
    type: "Feature",
    properties: { name: t.name ?? null, category: category(t), osmId: `way/${el.id}` },
    geometry: { type: "Polygon", coordinates: [ring] },
  });
}

writeFileSync(OUT, JSON.stringify({ type: "FeatureCollection", features }) + "\n");
console.log(`Wrote ${OUT}: ${features.length} campus buildings`);
