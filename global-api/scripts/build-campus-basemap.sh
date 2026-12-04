#!/usr/bin/env bash
# Build the campus basemap (public/map/basemap.pmtiles) by clipping the Mont-Houy
# bbox out of Protomaps' hosted global build over HTTP range requests — a few MB,
# no giant OSM download. Pairs with the Protomaps-schema style.json produced by
# scripts/generate-map-style.mjs. See docs/carte-map-tiles.md.
#
# Usage:
#   scripts/build-campus-basemap.sh                 # auto-detect latest build
#   PM_BUILD_URL=https://build.protomaps.com/20240115.pmtiles scripts/build-campus-basemap.sh
#
# Requires: curl. Downloads the go-pmtiles binary into .tools/ if not on PATH.
set -euo pipefail

# The Valenciennes Métropole agglomeration (the clients' MAX_BOUNDS,
# 3.42,50.27,3.69,50.49) plus 0.04° on every side (west,south,east,north), ~22 MB.
# The margin is half a min-zoom (12.5) viewport on the tallest phones: the camera
# centre can sit on the MAX_BOUNDS edge, and a tight extract made every road stop
# dead at the edge. Keep MAX_BOUNDS + that margin inside it:
# dashboard src/components/shared/map/campus.ts and mobile map-style.ts.
BBOX="3.38,50.23,3.73,50.53"
MAXZOOM=15   # Protomaps' global build tops out at z15; the map overzooms past it.

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/map/basemap.pmtiles"   # the MAP_DIR volume served by /api/carte/tiles
TOOLS="$ROOT/.tools"
mkdir -p "$TOOLS" "$(dirname "$OUT")"

# 1. Resolve the go-pmtiles binary ------------------------------------------------
if command -v pmtiles >/dev/null 2>&1; then
  PMTILES=pmtiles
else
  PMTILES="$TOOLS/pmtiles"
  if [ ! -x "$PMTILES" ]; then
    echo "› Downloading go-pmtiles…"
    TAG="$(curl -fsSL https://api.github.com/repos/protomaps/go-pmtiles/releases/latest \
      | grep -oE '"tag_name":\s*"[^"]+"' | head -1 | grep -oE 'v[0-9.]+')"
    TAG="${TAG:-v1.22.3}"
    VER="${TAG#v}"
    OS="$(uname -s)"; ARCH="$(uname -m)"
    case "$ARCH" in x86_64|amd64) ARCH=x86_64;; aarch64|arm64) ARCH=arm64;; esac
    URL="https://github.com/protomaps/go-pmtiles/releases/download/${TAG}/go-pmtiles_${VER}_${OS}_${ARCH}.tar.gz"
    echo "  $URL"
    curl -fsSL "$URL" -o "$TOOLS/pmtiles.tgz"
    tar -xzf "$TOOLS/pmtiles.tgz" -C "$TOOLS" pmtiles
    rm -f "$TOOLS/pmtiles.tgz"
    chmod +x "$PMTILES"
  fi
fi

# 2. Find a live Protomaps build URL ---------------------------------------------
find_build() {
  [ -n "${PM_BUILD_URL:-}" ] && { echo "$PM_BUILD_URL"; return; }
  for i in $(seq 0 10); do
    local d; d="$(date -u -d "-$i day" +%Y%m%d 2>/dev/null || date -u -v-"${i}"d +%Y%m%d)"
    local u="https://build.protomaps.com/${d}.pmtiles"
    if curl -fsS -r 0-0 "$u" -o /dev/null 2>/dev/null; then echo "$u"; return; fi
  done
  return 1
}
echo "› Locating latest Protomaps build…"
BUILD_URL="$(find_build)" || {
  echo "✗ Could not find a Protomaps build (network/date). Pass PM_BUILD_URL=… explicitly," >&2
  echo "  or draw the campus bbox at https://protomaps.com/downloads and save it as $OUT." >&2
  exit 1
}
echo "  using $BUILD_URL"

# 3. Extract the campus area -----------------------------------------------------
echo "› Extracting bbox $BBOX (maxzoom $MAXZOOM)…"
"$PMTILES" extract "$BUILD_URL" "$OUT" --bbox="$BBOX" --maxzoom="$MAXZOOM"

# 4. Validate --------------------------------------------------------------------
echo "› Result:"
"$PMTILES" show "$OUT" | head -20
echo "✓ Wrote $OUT"
echo "  Verify range support once served:  curl -I -H 'Range: bytes=0-99' <host>/map/basemap.pmtiles  (expect 206)"
