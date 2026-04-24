/**
 * UTM ↔ WGS84 conversion for common European CRS.
 *
 * Uses the WGS84 ellipsoid. For ETRS89 the difference vs WGS84 is < 1m in
 * continental Europe, so this works correctly for EPSG:25830 (ETRS89/UTM 30N)
 * and similar ETRS89 UTM zones.
 *
 * No external dependencies — implements the Transverse Mercator formulas
 * from the USGS Map Projections manual (Snyder, 1987).
 *
 * Limitations:
 *  - ~1 meter accuracy (good enough for model placement)
 *  - Only UTM (not Lambert, Albers, etc.)
 *  - User must know the UTM zone
 */

// WGS84 ellipsoid constants
const A = 6378137.0;             // Equatorial radius (m)
const F = 1 / 298.257223563;     // Flattening
const E2 = F * (2 - F);          // First eccentricity squared
const K0 = 0.9996;               // UTM scale factor
const FALSE_EASTING = 500000.0;
const FALSE_NORTHING_S = 10000000.0; // Southern hemisphere false northing

/**
 * Convert UTM easting/northing to WGS84 latitude/longitude.
 *
 * @param easting   UTM easting in meters
 * @param northing  UTM northing in meters
 * @param zone      UTM zone number (1-60)
 * @param north     true for northern hemisphere, false for southern
 */
export function utmToWgs84(
  easting: number,
  northing: number,
  zone: number,
  north: boolean = true,
): { latitude: number; longitude: number } {
  const x = easting - FALSE_EASTING;
  const y = north ? northing : northing - FALSE_NORTHING_S;

  // Central meridian of the zone (degrees)
  const lng0 = (zone - 1) * 6 - 180 + 3;
  const lng0Rad = (lng0 * Math.PI) / 180;

  // Footpoint latitude (iterative)
  const m = y / K0;
  const mu = m / (A * (1 - E2 / 4 - (3 * E2 * E2) / 64 - (5 * E2 * E2 * E2) / 256));

  const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 * e1 * e1) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * e1 * e1 * e1 * e1) / 32) * Math.sin(4 * mu) +
    ((151 * e1 * e1 * e1) / 96) * Math.sin(6 * mu);

  const n1 = A / Math.sqrt(1 - E2 * Math.sin(phi1) * Math.sin(phi1));
  const t1 = Math.tan(phi1) * Math.tan(phi1);
  const c1 = (E2 / (1 - E2)) * Math.cos(phi1) * Math.cos(phi1);
  const r1 = (A * (1 - E2)) / Math.pow(1 - E2 * Math.sin(phi1) * Math.sin(phi1), 1.5);
  const d = x / (n1 * K0);

  const phi =
    phi1 -
    ((n1 * Math.tan(phi1)) / r1) *
      ((d * d) / 2 -
        ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - (9 * E2) / (1 - E2)) * d * d * d * d) / 24 +
        ((61 +
          90 * t1 +
          298 * c1 +
          45 * t1 * t1 -
          (252 * E2) / (1 - E2) -
          3 * c1 * c1) *
          d * d * d * d * d * d) /
          720);

  const lng =
    lng0Rad +
    (d -
      ((1 + 2 * t1 + c1) * d * d * d) / 6 +
      ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + (8 * E2) / (1 - E2) + 24 * t1 * t1) *
        d * d * d * d * d) /
        120) /
      Math.cos(phi1);

  return {
    latitude: (phi * 180) / Math.PI,
    longitude: (lng * 180) / Math.PI,
  };
}

/**
 * Convert WGS84 latitude/longitude to UTM easting/northing.
 *
 * @param latitude   Latitude in degrees
 * @param longitude  Longitude in degrees
 * @param zone       Optional UTM zone (auto-detected if omitted)
 */
export function wgs84ToUtm(
  latitude: number,
  longitude: number,
  zone?: number,
): { easting: number; northing: number; zone: number; north: boolean } {
  const autoZone = zone ?? Math.floor((longitude + 180) / 6) + 1;
  const lng0 = (autoZone - 1) * 6 - 180 + 3;
  const lng0Rad = (lng0 * Math.PI) / 180;
  const phi = (latitude * Math.PI) / 180;
  const lng = (longitude * Math.PI) / 180;

  const n = A / Math.sqrt(1 - E2 * Math.sin(phi) * Math.sin(phi));
  const t = Math.tan(phi) * Math.tan(phi);
  const c = (E2 / (1 - E2)) * Math.cos(phi) * Math.cos(phi);
  const aa = Math.cos(phi) * (lng - lng0Rad);

  const m =
    A *
    ((1 - E2 / 4 - (3 * E2 * E2) / 64 - (5 * E2 * E2 * E2) / 256) * phi -
      ((3 * E2) / 8 + (3 * E2 * E2) / 32 + (45 * E2 * E2 * E2) / 1024) *
        Math.sin(2 * phi) +
      ((15 * E2 * E2) / 256 + (45 * E2 * E2 * E2) / 1024) * Math.sin(4 * phi) -
      ((35 * E2 * E2 * E2) / 3072) * Math.sin(6 * phi));

  const easting =
    K0 *
      n *
      (aa +
        ((1 - t + c) * aa * aa * aa) / 6 +
        ((5 - 18 * t + t * t + 72 * c - (58 * E2) / (1 - E2)) * aa * aa * aa * aa * aa) /
          120) +
    FALSE_EASTING;

  const northing =
    K0 *
      (m +
        n *
          Math.tan(phi) *
          ((aa * aa) / 2 +
            ((5 - t + 9 * c + 4 * c * c) * aa * aa * aa * aa) / 24 +
            ((61 - 58 * t + t * t + 600 * c - (330 * E2) / (1 - E2)) *
              aa * aa * aa * aa * aa * aa) /
              720)) +
    (latitude >= 0 ? 0 : FALSE_NORTHING_S);

  return {
    easting,
    northing,
    zone: autoZone,
    north: latitude >= 0,
  };
}
