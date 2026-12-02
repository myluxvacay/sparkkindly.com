// US ZIP centroids + haversine distance for the Deals Search API (Phase 2.10).
// The dataset (zip-centroids.json, ~41.5k ZIPs) is GeoNames postal data,
// CC BY 4.0 — see zip-centroids.README.md for source and attribution. It ships
// with the code on purpose: no geocoding call ever leaves the server, and the
// only location a caller ever supplies is a ZIP code.
import centroids from './zip-centroids.json';

export type LatLng = { lat: number; lng: number };

const TABLE = centroids as unknown as Record<string, [number, number]>;

export const isZip = (v: unknown): v is string => typeof v === 'string' && /^\d{5}$/.test(v);

export function zipCentroid(zip: string): LatLng | null {
  const row = TABLE[zip];
  return row ? { lat: row[0], lng: row[1] } : null;
}

export function knownZip(zip: unknown): zip is string {
  return isZip(zip) && zipCentroid(zip) !== null;
}

const EARTH_RADIUS_MILES = 3958.8;

// Great-circle distance in miles between two points, one decimal of precision
// (the API's contract: distanceMiles is a guide for ranking, not a survey).
export function distanceMiles(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * EARTH_RADIUS_MILES * Math.asin(Math.sqrt(h)) * 10) / 10;
}

// Miles between two ZIP centroids, or null when either ZIP is unknown.
export function zipDistanceMiles(fromZip: string, toZip: string): number | null {
  const a = zipCentroid(fromZip);
  const b = zipCentroid(toZip);
  return a && b ? distanceMiles(a, b) : null;
}
