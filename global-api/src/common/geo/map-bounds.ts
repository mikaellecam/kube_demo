/**
 * The area the carte covers: the Valenciennes Métropole agglomeration
 * (GENERAL-139). Same box as mobile `CAMPUS_MAX_BOUNDS` and dashboard
 * `campus.ts`; the basemap extract is wider on every side, so a point inside is
 * always on rendered tiles. Change all three together.
 */
export const MAP_BOUNDS = { west: 3.42, south: 50.27, east: 3.69, north: 50.49 } as const;

export function isInsideMapBounds(lat: number, lng: number): boolean {
  return (
    lat >= MAP_BOUNDS.south &&
    lat <= MAP_BOUNDS.north &&
    lng >= MAP_BOUNDS.west &&
    lng <= MAP_BOUNDS.east
  );
}
