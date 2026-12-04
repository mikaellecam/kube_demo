/**
 * Generates the shared MapLibre **basemap** style from @protomaps/basemaps and
 * writes it to public/map/style.json.
 *
 *   node scripts/generate-map-style.mjs
 *
 * This is background only — streets, neutral-gray buildings, labels. The campus
 * **building highlight** (red INSA / blue utility) is NOT baked in here: it lives
 * in the database (`campus_buildings`, managed by BDI) and the map clients fetch
 * it from GET /api/carte/buildings and overlay it at runtime. So regenerating
 * this style (or basemap.pmtiles) never affects the BDI-set buildings.
 *
 * The pmtiles source URL is ROOT-RELATIVE (`pmtiles:///map/basemap.pmtiles`) so
 * the dashboard resolves it same-origin; the mobile app rewrites it to absolute
 * (src/features/carte/use-map-style.ts).
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { layers, namedFlavor } from "@protomaps/basemaps";

const here = dirname(fileURLToPath(import.meta.url));
// MAP_DIR volume served by the backend at /api/carte/tiles (default global-api/map).
const outDir = resolve(here, "..", "map");
const outFile = resolve(outDir, "style.json");

const SOURCE = "protomaps";
const ASSETS = "https://protomaps.github.io/basemaps-assets";

const baseLayers = layers(SOURCE, namedFlavor("light"), { lang: "fr" });

/** Basemap POI kinds worth an icon ON the campus: the tram/bus stops. Every
 *  other kind (benches, toilets, stadiums, parks…) competed with the BDI places
 *  the clients draw on top and read as clutter. Outside the campus the city is a
 *  normal map, every POI kind kept. */
const KEEP_POI_KINDS = ["station", "bus_stop"];

/** The hand-drawn campus outline (from geojson.io), the boundary between the
 *  curated campus and the plain city. `within` is a filter expression both
 *  maplibre-gl JS and MapLibre Native evaluate per point feature. */
const region = JSON.parse(readFileSync(resolve(here, "campus-region.geojson"), "utf8"));
const campus = region.features?.[0]?.geometry ?? region.geometry ?? region;

for (const layer of baseLayers) {
  // Keep the basemap's own buildings neutral gray — context behind the campus
  // building overlay the clients add from the API.
  if (layer.id === "buildings" && layer.type === "fill") {
    layer.paint = { "fill-color": "#d8d8dd", "fill-opacity": 0.6 };
  }
  if (layer.id === "pois") {
    layer.filter = [
      "all",
      layer.filter,
      ["any", ["!", ["within", campus]], ["in", ["get", "kind"], ["literal", KEEP_POI_KINDS]]],
    ];
  }
}

// Past the extract there are no tiles, only the background. Paint it the land
// colour so a pan to the very edge shows blank land, not a grey "broken" void.
const earth = baseLayers.find((l) => l.id === "earth");
const background = baseLayers.find((l) => l.id === "background");
if (earth && background) background.paint = { "background-color": earth.paint["fill-color"] };

// No wash outside the campus (the old "campus-mask" spotlight): the map covers
// the agglomeration, and partner and coloc pins sit in the city. The campus still
// stands out through the clients' building overlay. Removing or reshaping a layer
// here means bumping mobile STYLE_CACHE_VERSION, or phones keep the old style.

const style = {
  version: 8,
  name: "Campus INSA HdF",
  glyphs: `${ASSETS}/fonts/{fontstack}/{range}.pbf`,
  sprite: `${ASSETS}/sprites/v4/light`,
  sources: {
    [SOURCE]: {
      type: "vector",
      // Standard XYZ vector tiles served by the backend from the pmtiles file —
      // works on MapLibre Native (which has no pmtiles:// protocol) AND maplibre-gl.
      // Root-relative: the dashboard resolves it same-origin; mobile rewrites to absolute.
      tiles: ["/api/carte/tiles/{z}/{x}/{y}"],
      minzoom: 0,
      maxzoom: 15,
      attribution:
        '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org">OpenStreetMap</a>',
    },
  },
  layers: baseLayers,
};

mkdirSync(outDir, { recursive: true });
writeFileSync(outFile, JSON.stringify(style, null, 2) + "\n");
console.log(
  `Wrote ${outFile} (${style.layers.length} basemap layers; buildings overlay is runtime)`,
);
