import proj4 from 'proj4';
import type { MgrsZoneSquare } from '../types/planner';

export const EPSG_4326 = 'EPSG:4326';
export const EPSG_2326 = 'EPSG:2326';
export const EPSG_32649 = 'EPSG:32649';
export const EPSG_32650 = 'EPSG:32650';

proj4.defs(
  EPSG_2326,
  '+proj=tmerc +lat_0=22.31213333333334 +lon_0=114.1785555555556 +k=1 +x_0=836694.05 +y_0=819069.8 +ellps=intl +towgs84=-162.619,-276.959,-161.764,0.067753,-2.243649,-1.158827,-1.094246 +units=m +no_defs'
);
proj4.defs(EPSG_32649, '+proj=utm +zone=49 +datum=WGS84 +units=m +no_defs');
proj4.defs(EPSG_32650, '+proj=utm +zone=50 +datum=WGS84 +units=m +no_defs');

export const HK_MGRS_ZONES: MgrsZoneSquare[] = ['50QJK', '50QKK', '49QGE', '49QHE'];

// Hong Kong bounding box in WGS84
export const HK_BOUNDS_WGS84: [[number, number], [number, number]] = [
  [113.815, 22.135],
  [114.455, 22.575],
];

export function lngLatToHk80(lng: number, lat: number): [number, number] {
  const [e, n] = proj4(EPSG_4326, EPSG_2326, [lng, lat]);
  return [e, n];
}

export function hk80ToLngLat(easting: number, northing: number): [number, number] {
  const [lng, lat] = proj4(EPSG_2326, EPSG_4326, [easting, northing]);
  return [lng, lat];
}

export function getUtmEpsgForLng(lng: number): typeof EPSG_32649 | typeof EPSG_32650 {
  return lng < 114.0 ? EPSG_32649 : EPSG_32650;
}

/**
 * Converts WGS84 [lng, lat] in Hong Kong to MGRS Zone Square (50QJK / 50QKK / 49QGE / 49QHE)
 * and 8-figure numeric Grid Reference (10m x 10m SW-corner truncated per NATO/Scout convention).
 */
export function lngLatToMgrs8(lng: number, lat: number): {
  zoneSquare: MgrsZoneSquare;
  eightDigit: string;
  easting4: string;
  northing4: string;
  utmEasting: number;
  utmNorthing: number;
  zoneNum: 49 | 50;
} {
  const zoneNum: 49 | 50 = lng < 114.0 ? 49 : 50;
  const epsg = zoneNum === 49 ? EPSG_32649 : EPSG_32650;
  const [easting, northing] = proj4(EPSG_4326, epsg, [lng, lat]);

  let zoneSquare: MgrsZoneSquare;
  if (zoneNum === 49) {
    zoneSquare = easting < 800000 ? '49QGE' : '49QHE';
  } else {
    zoneSquare = easting < 200000 ? '50QJK' : '50QKK';
  }

  const e100 = ((easting % 100000) + 100000) % 100000;
  const n100 = ((northing % 100000) + 100000) % 100000;

  const easting4 = Math.min(9999, Math.max(0, Math.floor(e100 / 10)))
    .toString()
    .padStart(4, '0');
  const northing4 = Math.min(9999, Math.max(0, Math.floor(n100 / 10)))
    .toString()
    .padStart(4, '0');

  return {
    zoneSquare,
    eightDigit: `${easting4}${northing4}`,
    easting4,
    northing4,
    utmEasting: easting,
    utmNorthing: northing,
    zoneNum,
  };
}

/**
 * Converts a Hong Kong MGRS Zone Square + 8-digit (or 6-digit) numeric GR back to WGS84 [lng, lat]
 * positioned at the center (+5m, +5m) of the 10m grid square.
 */
export function mgrsToLngLat(
  zoneSquare: MgrsZoneSquare,
  digitsRaw: string
): [number, number] | null {
  const cleaned = digitsRaw.replace(/\s+/g, '');
  if (!/^\d{6}$|^\d{8}$/.test(cleaned)) {
    return null;
  }

  const half = cleaned.length / 2;
  const scale = half === 4 ? 10 : 100;
  const eLocal = parseInt(cleaned.slice(0, half), 10) * scale + scale / 2;
  const nLocal = parseInt(cleaned.slice(half), 10) * scale + scale / 2;

  let epsg: string;
  let eBase: number;
  const nBase = 2400000; // All HK squares GE/HE/JK/KK sit in the 2,400,000m Northing band

  switch (zoneSquare) {
    case '49QGE':
      epsg = EPSG_32649;
      eBase = 700000;
      break;
    case '49QHE':
      epsg = EPSG_32649;
      eBase = 800000;
      break;
    case '50QJK':
      epsg = EPSG_32650;
      eBase = 100000;
      break;
    case '50QKK':
      epsg = EPSG_32650;
      eBase = 200000;
      break;
  }

  const [lng, lat] = proj4(epsg, EPSG_4326, [eBase + eLocal, nBase + nLocal]);
  return [lng, lat];
}

export function formatMgrs8Display(eightDigit: string): string {
  const d = eightDigit.replace(/\s+/g, '');
  if (d.length === 8) {
    return `${d.slice(0, 4)} ${d.slice(4)}`;
  }
  return eightDigit;
}

/**
 * Direct CP-to-CP MGRS Grid Bearing (0..360 integer degrees), measured relative to
 * the departure Checkpoint's local UTM/MGRS Grid North (matching compass protractor reading).
 */
export function computeMgrsGridBearingDeg(
  fromLng: number,
  fromLat: number,
  toLng: number,
  toLat: number
): number {
  const localUtm = getUtmEpsgForLng(fromLng);
  const [e1, n1] = proj4(EPSG_4326, localUtm, [fromLng, fromLat]);
  const [e2, n2] = proj4(EPSG_4326, localUtm, [toLng, toLat]);
  const dE = e2 - e1;
  const dN = n2 - n1;
  if (Math.abs(dE) < 0.01 && Math.abs(dN) < 0.01) {
    return 0;
  }
  const rad = Math.atan2(dE, dN);
  const deg = ((rad * 180) / Math.PI + 360) % 360;
  return Math.round(deg) % 360;
}

/**
 * Computes planar distance in meters along a sequence of [lng, lat] coordinates using HK1980 Grid (EPSG:2326).
 */
export function computePolylineDistanceMeters(coords: [number, number][]): number {
  if (coords.length < 2) return 0;
  let total = 0;
  let prev = lngLatToHk80(coords[0][0], coords[0][1]);
  for (let i = 1; i < coords.length; i++) {
    const cur = lngLatToHk80(coords[i][0], coords[i][1]);
    total += Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
    prev = cur;
  }
  return total;
}

/**
 * Builds GeoJSON lines & 2-digit grid labels for the 1 km WGS84 MGRS grid across Hong Kong,
 * accurately splitting Zone 49Q (west of 114°E) and Zone 50Q (east of 114°E).
 */
export interface GeoJsonLineFeature {
  type: 'Feature';
  properties: Record<string, unknown>;
  geometry: {
    type: 'LineString';
    coordinates: [number, number][];
  };
}

export interface GeoJsonPointFeature {
  type: 'Feature';
  properties: Record<string, unknown>;
  geometry: {
    type: 'Point';
    coordinates: [number, number];
  };
}

export interface GeoJsonFeatureCollection<F> {
  type: 'FeatureCollection';
  features: F[];
}

export function buildMgrs1kmGridGeoJson(bbox: {
  west: number;
  south: number;
  east: number;
  north: number;
}): {
  lines: GeoJsonFeatureCollection<GeoJsonLineFeature>;
  labels: GeoJsonFeatureCollection<GeoJsonPointFeature>;
} {
  const west = Math.max(113.8, bbox.west - 0.02);
  const east = Math.min(114.48, bbox.east + 0.02);
  const south = Math.max(22.12, bbox.south - 0.02);
  const north = Math.min(22.59, bbox.north + 0.02);

  const lineFeatures: GeoJsonLineFeature[] = [];
  const labelFeatures: GeoJsonPointFeature[] = [];

  const clipLineToMeridian = (
    p1: [number, number],
    p2: [number, number],
    side: 'west49' | 'east50'
  ): [number, number][] | null => {
    const MERIDIAN = 114.0;
    const ok1 = side === 'west49' ? p1[0] <= MERIDIAN : p1[0] >= MERIDIAN;
    const ok2 = side === 'west49' ? p2[0] <= MERIDIAN : p2[0] >= MERIDIAN;
    if (ok1 && ok2) return [p1, p2];
    if (!ok1 && !ok2) return null;
    const t = (MERIDIAN - p1[0]) / (p2[0] - p1[0]);
    const cross: [number, number] = [MERIDIAN, p1[1] + t * (p2[1] - p1[1])];
    return ok1 ? [p1, cross] : [cross, p2];
  };

  const addZoneGrid = (epsg: string, zoneWest: number, zoneEast: number, side: 'west49' | 'east50') => {
    if (zoneWest >= zoneEast) return;
    const corners = [
      proj4(EPSG_4326, epsg, [zoneWest, south]),
      proj4(EPSG_4326, epsg, [zoneEast, south]),
      proj4(EPSG_4326, epsg, [zoneWest, north]),
      proj4(EPSG_4326, epsg, [zoneEast, north]),
    ];
    const minE = Math.floor(Math.min(...corners.map((c) => c[0])) / 1000) * 1000;
    const maxE = Math.ceil(Math.max(...corners.map((c) => c[0])) / 1000) * 1000;
    const minN = Math.floor(Math.min(...corners.map((c) => c[1])) / 1000) * 1000;
    const maxN = Math.ceil(Math.max(...corners.map((c) => c[1])) / 1000) * 1000;

    // Vertical Easting lines (every 1000 m)
    for (let e = minE; e <= maxE; e += 1000) {
      const p1 = proj4(epsg, EPSG_4326, [e, minN]) as [number, number];
      const p2 = proj4(epsg, EPSG_4326, [e, maxN]) as [number, number];
      const clipped = clipLineToMeridian(p1, p2, side);
      if (!clipped) continue;
      const is10km = e % 10000 === 0;
      const twoDigit = Math.floor(((e % 100000) + 100000) % 100000 / 1000)
        .toString()
        .padStart(2, '0');
      lineFeatures.push({
        type: 'Feature',
        properties: { kind: is10km ? 'major' : 'grid1km', axis: 'E', label: twoDigit },
        geometry: { type: 'LineString', coordinates: clipped },
      });

      // Place Easting label near bottom/top of visible viewport
      const labelLat = Math.max(south + 0.022, bbox.south + (bbox.north - bbox.south) * 0.05);
      const tLbl = (labelLat - clipped[0][1]) / (clipped[1][1] - clipped[0][1] || 1e-6);
      if (tLbl >= 0.02 && tLbl <= 0.98) {
        const lblLng = clipped[0][0] + tLbl * (clipped[1][0] - clipped[0][0]);
        if (lblLng >= bbox.west && lblLng <= bbox.east) {
          labelFeatures.push({
            type: 'Feature',
            properties: { label: twoDigit, axis: 'E', is10km },
            geometry: { type: 'Point', coordinates: [lblLng, labelLat] },
          });
        }
      }
    }

    // Horizontal Northing lines (every 1000 m)
    for (let n = minN; n <= maxN; n += 1000) {
      const p1 = proj4(epsg, EPSG_4326, [minE, n]) as [number, number];
      const p2 = proj4(epsg, EPSG_4326, [maxE, n]) as [number, number];
      const clipped = clipLineToMeridian(p1, p2, side);
      if (!clipped) continue;
      const is10km = n % 10000 === 0;
      const twoDigit = Math.floor(((n % 100000) + 100000) % 100000 / 1000)
        .toString()
        .padStart(2, '0');
      lineFeatures.push({
        type: 'Feature',
        properties: { kind: is10km ? 'major' : 'grid1km', axis: 'N', label: twoDigit },
        geometry: { type: 'LineString', coordinates: clipped },
      });

      const targetLng =
        side === 'west49'
          ? Math.max(west + 0.01, bbox.west + (bbox.east - bbox.west) * 0.04)
          : Math.max(114.004, bbox.west + (bbox.east - bbox.west) * 0.04);
      const minSegLng = Math.min(clipped[0][0], clipped[1][0]);
      const maxSegLng = Math.max(clipped[0][0], clipped[1][0]);
      if (targetLng >= minSegLng && targetLng <= maxSegLng) {
        const tLbl = (targetLng - clipped[0][0]) / (clipped[1][0] - clipped[0][0] || 1e-6);
        const lblLat = clipped[0][1] + tLbl * (clipped[1][1] - clipped[0][1]);
        if (lblLat >= bbox.south && lblLat <= bbox.north) {
          labelFeatures.push({
            type: 'Feature',
            properties: { label: twoDigit, axis: 'N', is10km },
            geometry: { type: 'Point', coordinates: [targetLng, lblLat] },
          });
        }
      }
    }
  };

  if (west < 114.0) {
    addZoneGrid(EPSG_32649, west, Math.min(114.0, east), 'west49');
  }
  if (east > 114.0) {
    addZoneGrid(EPSG_32650, Math.max(114.0, west), east, 'east50');
  }

  // Add the 114°00'E UTM Zone 49Q / 50Q boundary line
  if (west <= 114.0 && east >= 114.0) {
    lineFeatures.push({
      type: 'Feature',
      properties: { kind: 'zoneBoundary', label: '49Q | 50Q (114°E)' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [114.0, south],
          [114.0, north],
        ],
      },
    });
  }

  return {
    lines: { type: 'FeatureCollection', features: lineFeatures },
    labels: { type: 'FeatureCollection', features: labelFeatures },
  };
}
