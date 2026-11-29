import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import {
  Camera,
  GeoJSONSource,
  Layer,
  Map,
  type StyleSpecification,
} from '@maplibre/maplibre-react-native';
import type {
  DestinationPlace,
  GpsCoordinate,
  PedestrianRoute,
} from '../types/navigation.types';
import { calculateDistanceMeters } from '../utils/geoUtils';

const OSM_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';

const MINIMAL_OFFLINE_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [
    {
      id: 'background',
      type: 'background',
      paint: { 'background-color': '#111827' },
    },
  ],
};

interface AccessibleMapProps {
  currentLocation: GpsCoordinate | null;
  destination: DestinationPlace | null;
  route: PedestrianRoute | null;
  currentStepIndex?: number;
  followUser?: boolean;
}

function sanitizeOnlineStyle(raw: Record<string, unknown>): StyleSpecification | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.layers)) {
    return null;
  }
  const rawSources = (raw.sources as Record<string, Record<string, unknown>>) ?? {};
  const cleanSources: Record<string, Record<string, unknown>> = {};
  for (const [key, src] of Object.entries(rawSources)) {
    if (!src || typeof src !== 'object') continue;
    // Drop sources with empty url "" that trigger "Unable to parse resourceUrl"
    if (typeof src.url === 'string' && src.url.trim() === '') continue;
    cleanSources[key] = src;
  }

  // Drop text/glyph symbol layers so missing font PBFs never cause 404 spam
  const cleanLayers = (raw.layers as Array<Record<string, unknown>>)
    .filter(layer => {
      if (!layer || typeof layer !== 'object') return false;
      const src = layer.source;
      if (typeof src === 'string' && !cleanSources[src]) return false;
      const layout = layer.layout as Record<string, unknown> | undefined;
      if (layer.type === 'symbol' && layout && ('text-field' in layout || 'text-font' in layout)) {
        return false;
      }
      return true;
    });

  return {
    ...(raw as unknown as StyleSpecification),
    version: 8,
    sources: cleanSources as unknown as StyleSpecification['sources'],
    layers: cleanLayers as unknown as StyleSpecification['layers'],
  };
}

function normalizePolylineToLonLat(
  points: Array<[number, number]>,
  referenceLoc: GpsCoordinate | null,
): Array<[number, number]> {
  if (points.length === 0) return [];
  const [a, b] = points[0];
  let isSwapped = false;
  if (referenceLoc) {
    const directDist =
      Math.abs(a - referenceLoc.longitude) + Math.abs(b - referenceLoc.latitude);
    const swappedDist =
      Math.abs(b - referenceLoc.longitude) + Math.abs(a - referenceLoc.latitude);
    isSwapped = swappedDist < directDist;
  } else if (Math.abs(a) <= 90 && Math.abs(b) > 90) {
    isSwapped = true;
  }
  return isSwapped ? points.map(([lat, lon]) => [lon, lat] as [number, number]) : points;
}

function findNearestPointIndex(
  coords: Array<[number, number]>,
  loc: GpsCoordinate,
): number {
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < coords.length; i++) {
    const [lon, lat] = coords[i];
    const d = (lon - loc.longitude) ** 2 + (lat - loc.latitude) ** 2;
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function shortestAngleDelta(a: number, b: number): number {
  const diff = ((b - a + 540) % 360) - 180;
  return Math.abs(diff);
}

function smoothAngle(prev: number, next: number, alpha = 0.25): number {
  const delta = ((next - prev + 540) % 360) - 180;
  return (prev + alpha * delta + 360) % 360;
}

/**
 * Fast, never-blank pedestrian navigation map:
 * - Renders local minimal style immediately, then upgrades to sanitized online style
 * - Smooth follow mode (updates at most 1/sec on >3m move or >15deg turn, ignores heading <0.5 m/s)
 * - Route line (blue + white outline), grey walked segment, user dot + heading arrow, destination pin
 */
export function AccessibleMap({
  currentLocation,
  destination,
  route,
  currentStepIndex = 0,
  followUser = true,
}: AccessibleMapProps) {
  const [onlineStyle, setOnlineStyle] = useState<StyleSpecification | null>(null);
  const [tilesUnavailable, setTilesUnavailable] = useState(false);
  const [isFittingBounds, setIsFittingBounds] = useState(false);
  const [userPanned, setUserPanned] = useState(false);

  const [followCam, setFollowCam] = useState<{
    center: [number, number];
    heading: number;
  } | null>(null);
  const followMetaRef = useRef<{
    lat: number;
    lon: number;
    heading: number;
    at: number;
  } | null>(null);

  useEffect(() => {
    let active = true;
    const t0 = Date.now();

    NetInfo.fetch()
      .then(async state => {
        if (!active) return;
        const online = Boolean(state.isConnected && state.isInternetReachable !== false);
        if (!online) {
          console.log('[NAV] MAP_STYLE_ERROR reason=offline');
          setTilesUnavailable(true);
          return;
        }
        try {
          const resp = await fetch(OSM_STYLE_URL);
          if (!resp.ok) {
            throw new Error(`HTTP_${resp.status}`);
          }
          const raw = (await resp.json()) as Record<string, unknown>;
          const clean = sanitizeOnlineStyle(raw);
          if (!active) return;
          if (!clean) {
            console.log('[NAV] MAP_STYLE_ERROR reason=invalid_style_json');
            setTilesUnavailable(true);
            return;
          }
          setOnlineStyle(clean);
          setTilesUnavailable(false);
          console.log(`[NAV] MAP_STYLE_LOADED ms=${Date.now() - t0}`);
        } catch (err) {
          if (!active) return;
          const reason = err instanceof Error ? err.message : 'fetch_failed';
          console.log(`[NAV] MAP_STYLE_ERROR reason=${reason}`);
          setTilesUnavailable(true);
        }
      })
      .catch(() => {
        if (active) setTilesUnavailable(true);
      });

    return () => {
      active = false;
    };
  }, []);

  const normalizedPolyline = useMemo(() => {
    if (!route || route.polyline.length === 0) {
      return [];
    }
    return normalizePolylineToLonLat(route.polyline, currentLocation);
  }, [route, currentLocation]);

  useEffect(() => {
    if (!route) {
      setIsFittingBounds(false);
      return;
    }
    const pts = normalizedPolyline;
    if (pts.length > 0) {
      console.log(
        `[NAV] ROUTE_DRAW points=${pts.length} first=[${pts[0][0].toFixed(5)},${pts[0][1].toFixed(5)}] last=[${pts[pts.length - 1][0].toFixed(5)},${pts[pts.length - 1][1].toFixed(5)}]`,
      );
    } else {
      console.log('[NAV] ROUTE_DRAW points=0');
    }

    if (pts.length >= 2) {
      setUserPanned(false);
      setIsFittingBounds(true);
      console.log('[NAV] CAMERA_FIT');
      const timer = setTimeout(() => {
        setIsFittingBounds(false);
      }, 1400);
      return () => clearTimeout(timer);
    }
  }, [route, normalizedPolyline]);

  // Throttled + smoothed follow camera updates
  useEffect(() => {
    if (!currentLocation || !followUser || isFittingBounds || userPanned) {
      return;
    }
    const now = Date.now();
    const prev = followMetaRef.current;

    const movingFastEnough =
      currentLocation.speedMetersPerSec !== null &&
      currentLocation.speedMetersPerSec >= 0.5 &&
      currentLocation.headingDegrees !== null;

    if (!prev) {
      const initialHeading = movingFastEnough
        ? Math.round(currentLocation.headingDegrees!)
        : 0;
      followMetaRef.current = {
        lat: currentLocation.latitude,
        lon: currentLocation.longitude,
        heading: initialHeading,
        at: now,
      };
      setFollowCam({
        center: [currentLocation.longitude, currentLocation.latitude],
        heading: initialHeading,
      });
      console.log(`[NAV] FOLLOW heading=${initialHeading}`);
      return;
    }

    if (now - prev.at < 1000) {
      return;
    }

    const movedMeters = calculateDistanceMeters(
      prev.lat,
      prev.lon,
      currentLocation.latitude,
      currentLocation.longitude,
    );

    const nextHeading = movingFastEnough
      ? smoothAngle(prev.heading, currentLocation.headingDegrees!)
      : prev.heading;
    const headingDelta = shortestAngleDelta(prev.heading, nextHeading);

    if (movedMeters > 3 || headingDelta > 15) {
      const roundedHeading = Math.round(nextHeading);
      followMetaRef.current = {
        lat: currentLocation.latitude,
        lon: currentLocation.longitude,
        heading: nextHeading,
        at: now,
      };
      setFollowCam({
        center: [currentLocation.longitude, currentLocation.latitude],
        heading: roundedHeading,
      });
      console.log(`[NAV] FOLLOW heading=${roundedHeading}`);
    }
  }, [currentLocation, followUser, isFittingBounds, userPanned]);

  const userGeoJson = useMemo(() => {
    if (!currentLocation) return null;
    return {
      type: 'FeatureCollection' as const,
      features: [
        {
          type: 'Feature' as const,
          properties: {
            heading: followCam?.heading ?? 0,
            arrow: '▲',
          },
          geometry: {
            type: 'Point' as const,
            coordinates: [currentLocation.longitude, currentLocation.latitude],
          },
        },
      ],
    };
  }, [currentLocation, followCam?.heading]);

  const destinationGeoJson = useMemo(() => {
    if (!destination) return null;
    return {
      type: 'FeatureCollection' as const,
      features: [
        {
          type: 'Feature' as const,
          properties: { name: destination.name },
          geometry: {
            type: 'Point' as const,
            coordinates: [destination.longitude, destination.latitude],
          },
        },
      ],
    };
  }, [destination]);

  const { walkedGeoJson, remainingGeoJson } = useMemo(() => {
    if (normalizedPolyline.length < 2) {
      return { walkedGeoJson: null, remainingGeoJson: null };
    }
    const splitIdx = currentLocation
      ? findNearestPointIndex(normalizedPolyline, currentLocation)
      : 0;
    const walkedCoords = splitIdx >= 1 ? normalizedPolyline.slice(0, splitIdx + 1) : [];
    const remainingCoords = normalizedPolyline.slice(Math.max(0, splitIdx));
    return {
      walkedGeoJson:
        walkedCoords.length >= 2
          ? {
              type: 'FeatureCollection' as const,
              features: [
                {
                  type: 'Feature' as const,
                  properties: {},
                  geometry: {
                    type: 'LineString' as const,
                    coordinates: walkedCoords,
                  },
                },
              ],
            }
          : null,
      remainingGeoJson:
        remainingCoords.length >= 2
          ? {
              type: 'FeatureCollection' as const,
              features: [
                {
                  type: 'Feature' as const,
                  properties: {},
                  geometry: {
                    type: 'LineString' as const,
                    coordinates: remainingCoords,
                  },
                },
              ],
            }
          : null,
    };
  }, [normalizedPolyline, currentLocation]);

  const nextManeuverGeoJson = useMemo(() => {
    if (!route || route.steps.length === 0) return null;
    const idx = Math.min(currentStepIndex, route.steps.length - 1);
    const step = route.steps[idx];
    if (!step) return null;
    return {
      type: 'FeatureCollection' as const,
      features: [
        {
          type: 'Feature' as const,
          properties: { label: step.instruction },
          geometry: {
            type: 'Point' as const,
            coordinates: [step.longitude, step.latitude],
          },
        },
      ],
    };
  }, [route, currentStepIndex]);

  const routeBounds = useMemo(() => {
    if (!currentLocation || !destination || normalizedPolyline.length < 2) {
      return undefined;
    }
    let minLon = Math.min(currentLocation.longitude, destination.longitude);
    let maxLon = Math.max(currentLocation.longitude, destination.longitude);
    let minLat = Math.min(currentLocation.latitude, destination.latitude);
    let maxLat = Math.max(currentLocation.latitude, destination.latitude);
    for (const [lon, lat] of normalizedPolyline) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    return [minLon, minLat, maxLon, maxLat] as [number, number, number, number];
  }, [currentLocation, destination, normalizedPolyline]);

  if (!currentLocation) {
    return (
      <View
        style={styles.waitingCard}
        accessible
        accessibilityLabel="Waiting for GPS">
        <Text style={styles.waitingTitle}>Waiting for GPS</Text>
        <Text style={styles.waitingSubtitle}>Acquiring your location…</Text>
      </View>
    );
  }

  if (route && normalizedPolyline.length < 2) {
    return (
      <View
        style={styles.waitingCard}
        accessible
        accessibilityLabel="Route not available">
        <Text style={styles.waitingTitle}>Route not available</Text>
        <Text style={styles.waitingSubtitle}>Could not draw pedestrian path.</Text>
      </View>
    );
  }

  const initialCenter: [number, number] = [
    currentLocation.longitude,
    currentLocation.latitude,
  ];
  const activeCenter = followCam?.center ?? initialCenter;
  const activeHeading = followCam?.heading ?? 0;
  const shouldFollow = followUser && !isFittingBounds && !userPanned;

  return (
    <View
      style={styles.container}
      accessible
      accessibilityLabel="Interactive pedestrian navigation map">
      <Map
        style={styles.map}
        mapStyle={onlineStyle ?? MINIMAL_OFFLINE_STYLE}
        attribution={false}
        onRegionWillChange={e => {
          if (e.nativeEvent?.userInteraction) {
            setUserPanned(true);
          }
        }}>
        {isFittingBounds && routeBounds ? (
          <Camera
            bounds={routeBounds}
            padding={{ top: 40, right: 40, bottom: 240, left: 40 }}
            duration={500}
            initialViewState={{
              center: initialCenter,
              zoom: 16,
            }}
          />
        ) : (
          <Camera
            center={shouldFollow ? activeCenter : undefined}
            zoom={shouldFollow ? 17 : undefined}
            bearing={shouldFollow ? activeHeading : undefined}
            pitch={shouldFollow ? 45 : undefined}
            padding={shouldFollow ? { top: 180, right: 0, bottom: 0, left: 0 } : undefined}
            duration={400}
            initialViewState={{
              center: initialCenter,
              zoom: 16,
            }}
          />
        )}

        {walkedGeoJson && (
          <GeoJSONSource id="pedestrian-walked-source" data={walkedGeoJson}>
            <Layer
              id="pedestrian-walked-line"
              type="line"
              paint={{
                'line-color': '#6B7280',
                'line-width': 8,
                'line-opacity': 0.85,
              }}
              layout={{
                'line-cap': 'round',
                'line-join': 'round',
              }}
            />
          </GeoJSONSource>
        )}

        {remainingGeoJson && (
          <GeoJSONSource id="pedestrian-route-source" data={remainingGeoJson}>
            <Layer
              id="pedestrian-route-outline"
              type="line"
              paint={{
                'line-color': '#FFFFFF',
                'line-width': 12,
                'line-opacity': 0.95,
              }}
              layout={{
                'line-cap': 'round',
                'line-join': 'round',
              }}
            />
            <Layer
              id="pedestrian-route-line"
              type="line"
              paint={{
                'line-color': '#2563EB',
                'line-width': 8,
                'line-opacity': 1,
              }}
              layout={{
                'line-cap': 'round',
                'line-join': 'round',
              }}
            />
          </GeoJSONSource>
        )}

        {nextManeuverGeoJson && (
          <GeoJSONSource id="next-maneuver-source" data={nextManeuverGeoJson}>
            <Layer
              id="next-maneuver-circle"
              type="circle"
              paint={{
                'circle-radius': 12,
                'circle-color': '#FFD400',
                'circle-stroke-width': 3,
                'circle-stroke-color': '#000000',
              }}
            />
          </GeoJSONSource>
        )}

        {destinationGeoJson && (
          <GeoJSONSource id="destination-source" data={destinationGeoJson}>
            <Layer
              id="destination-marker"
              type="circle"
              paint={{
                'circle-radius': 12,
                'circle-color': '#DC2626',
                'circle-stroke-width': 3,
                'circle-stroke-color': '#FFFFFF',
              }}
            />
          </GeoJSONSource>
        )}

        {userGeoJson && (
          <GeoJSONSource id="user-location-source" data={userGeoJson}>
            <Layer
              id="user-location-halo"
              type="circle"
              paint={{
                'circle-radius': 18,
                'circle-color': '#3B82F6',
                'circle-opacity': 0.28,
              }}
            />
            <Layer
              id="user-location-dot"
              type="circle"
              paint={{
                'circle-radius': 10,
                'circle-color': '#2563EB',
                'circle-stroke-width': 3,
                'circle-stroke-color': '#FFFFFF',
              }}
            />
          </GeoJSONSource>
        )}
      </Map>

      {userPanned ? (
        <TouchableOpacity
          style={styles.recenterButton}
          onPress={() => setUserPanned(false)}
          accessibilityRole="button"
          accessibilityLabel="Recenter map on your location">
          <Text style={styles.recenterText}>Recenter</Text>
        </TouchableOpacity>
      ) : null}

      {tilesUnavailable ? (
        <View style={styles.tilesBadge}>
          <Text style={styles.tilesBadgeText}>Map tiles unavailable</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#111827',
  },
  map: {
    flex: 1,
  },
  waitingCard: {
    flex: 1,
    backgroundColor: '#111827',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
    borderWidth: 2,
    borderColor: '#FFD400',
    borderRadius: 12,
  },
  waitingTitle: {
    color: '#FFD400',
    fontSize: 28,
    fontWeight: '700',
    textAlign: 'center',
  },
  waitingSubtitle: {
    color: '#FFFFFF',
    fontSize: 18,
    marginTop: 8,
    textAlign: 'center',
  },
  recenterButton: {
    position: 'absolute',
    bottom: 278,
    left: 10,
    minHeight: 72,
    minWidth: 112,
    backgroundColor: '#FFD400',
    borderRadius: 12,
    borderWidth: 2,
    borderColor: '#000000',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 14,
  },
  recenterText: {
    color: '#000000',
    fontSize: 18,
    fontWeight: '800',
  },
  tilesBadge: {
    position: 'absolute',
    bottom: 278,
    right: 10,
    backgroundColor: 'rgba(17, 24, 39, 0.9)',
    borderWidth: 1,
    borderColor: '#FFD400',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  tilesBadgeText: {
    color: '#FFD400',
    fontSize: 13,
    fontWeight: '700',
  },
});
