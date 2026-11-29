import type { GpsCoordinate } from '../types/navigation.types';

/**
 * Geographic bounds for Karwar, Karnataka, India: [westLon, southLat, eastLon, northLat].
 */
export const KARWAR_BOUNDS: [number, number, number, number] = [
  74.08, 14.75, 74.18, 14.86,
];

/** Default map center for Karwar [longitude, latitude] before first GPS fix. */
export const KARWAR_CENTER: [number, number] = [74.124, 14.8136];

/** Threshold above which GPS accuracy is considered weak for pedestrian turns. */
export const POOR_GPS_ACCURACY_METERS = 25;

export function isInsideKarwar(latitude: number, longitude: number): boolean {
  const [west, south, east, north] = KARWAR_BOUNDS;
  return (
    longitude >= west &&
    longitude <= east &&
    latitude >= south &&
    latitude <= north
  );
}

export function isGpsAccuracyWeak(
  coord: GpsCoordinate | null,
  thresholdMeters = POOR_GPS_ACCURACY_METERS,
): boolean {
  if (!coord || coord.accuracyMeters === null) {
    return true;
  }
  return coord.accuracyMeters > thresholdMeters;
}

/**
 * Computes great-circle distance in meters between two WGS84 coordinates.
 */
export function calculateDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const earthRadiusMeters = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusMeters * c;
}

export function formatDistance(meters: number): string {
  if (meters < 1000) {
    return `${Math.round(meters)} m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}

/**
 * Computes minimum distance in meters from a point (lat, lon) to a GeoJSON
 * polyline of [longitude, latitude] vertices using local equirectangular projection.
 */
export function distanceToPolylineMeters(
  lat: number,
  lon: number,
  polyline: Array<[number, number]>,
): number {
  if (polyline.length === 0) {
    return Infinity;
  }
  if (polyline.length === 1) {
    return calculateDistanceMeters(lat, lon, polyline[0][1], polyline[0][0]);
  }

  const metersPerDegLat = 111320;
  const metersPerDegLon = 111320 * Math.cos((lat * Math.PI) / 180);

  let minDistSq = Infinity;
  for (let i = 0; i < polyline.length - 1; i++) {
    const [axLon, ayLat] = polyline[i];
    const [bxLon, byLat] = polyline[i + 1];

    const ax = (axLon - lon) * metersPerDegLon;
    const ay = (ayLat - lat) * metersPerDegLat;
    const bx = (bxLon - lon) * metersPerDegLon;
    const by = (byLat - lat) * metersPerDegLat;

    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;

    let projX = ax;
    let projY = ay;
    if (lenSq > 0) {
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
      projX = ax + t * dx;
      projY = ay + t * dy;
    }

    const distSq = projX * projX + projY * projY;
    if (distSq < minDistSq) {
      minDistSq = distSq;
    }
  }

  return Math.sqrt(minDistSq);
}

