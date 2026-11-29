import type {
  DestinationPlace,
  GpsCoordinate,
  PedestrianRoute,
  RouteStep,
} from '../../types/navigation.types';
import { calculateDistanceMeters } from '../../utils/geoUtils';

/**
 * Online destination search via OpenStreetMap Nominatim.
 * Used when outside Karwar (with internet) or when offline pack isn't ready.
 */
export async function searchOnlineDestinations(
  query: string,
  userLocation: GpsCoordinate | null,
  limit = 10,
): Promise<DestinationPlace[]> {
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }

  let url = `https://nominatim.openstreetmap.org/search?format=json&limit=${limit}&q=${encodeURIComponent(
    trimmed,
  )}`;
  if (userLocation) {
    // Bias search around a ~50 km box centered on userLocation
    const dLat = 0.45;
    const dLon = 0.45;
    const left = (userLocation.longitude - dLon).toFixed(4);
    const right = (userLocation.longitude + dLon).toFixed(4);
    const top = (userLocation.latitude + dLat).toFixed(4);
    const bottom = (userLocation.latitude - dLat).toFixed(4);
    url += `&viewbox=${left},${top},${right},${bottom}&bounded=0`;
  }

  const response = await fetch(url, {
    headers: {
      'User-Agent': 'BlindAssistNav/1.0 (Academic Accessibility Project)',
    },
  });
  if (!response.ok) {
    throw new Error(`Online search failed (HTTP ${response.status})`);
  }

  const results = (await response.json()) as Array<{
    place_id: number;
    display_name: string;
    type?: string;
    lat: string;
    lon: string;
  }>;

  const mapped = results.map(item => {
    const lat = parseFloat(item.lat);
    const lon = parseFloat(item.lon);
    return {
      id: `nominatim_${item.place_id}`,
      name: item.display_name.split(',')[0] || item.display_name,
      category: item.type,
      latitude: lat,
      longitude: lon,
      distanceMeters: userLocation
        ? calculateDistanceMeters(userLocation.latitude, userLocation.longitude, lat, lon)
        : undefined,
    };
  });

  if (userLocation) {
    mapped.sort((a, b) => (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity));
    const nearby = mapped.filter(m => (m.distanceMeters ?? Infinity) <= 50000);
    if (nearby.length > 0) {
      return nearby.slice(0, 5);
    }
  }
  return mapped.slice(0, 5);
}

/**
 * Online pedestrian routing via OSM foot router (routing.openstreetmap.de/routed-foot),
 * falling back to OSRM foot endpoint if unreachable.
 */
export async function calculateOnlinePedestrianRoute(
  start: GpsCoordinate,
  destLat: number,
  destLon: number,
): Promise<PedestrianRoute> {
  const path = `${start.longitude},${start.latitude};${destLon},${destLat}?overview=full&geometries=geojson&steps=true`;
  const endpoints = [
    {
      provider: 'openstreetmap-routed-foot',
      url: `https://routing.openstreetmap.de/routed-foot/route/v1/foot/${path}`,
    },
    {
      provider: 'project-osrm-foot',
      url: `https://router.project-osrm.org/route/v1/foot/${path}`,
    },
  ];

  let data: { routes?: Array<Record<string, unknown>> } | null = null;
  let usedProvider = endpoints[0].provider;
  let lastError: Error | null = null;

  for (const ep of endpoints) {
    try {
      const response = await fetch(ep.url);
      if (!response.ok) {
        lastError = new Error(`Online routing failed (HTTP ${response.status})`);
        continue;
      }
      const json = await response.json();
      if (json?.routes?.[0]) {
        data = json;
        usedProvider = ep.provider;
        break;
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  const route = data?.routes?.[0] as
    | {
        distance: number;
        duration: number;
        geometry: { coordinates: Array<[number, number]> };
        legs?: Array<{
          steps?: Array<{
            distance: number;
            duration: number;
            name?: string;
            maneuver: { modifier?: string; type?: string; location: [number, number] };
          }>;
        }>;
      }
    | undefined;
  if (!route) {
    throw lastError ?? new Error('No online pedestrian route found.');
  }

  const steps: RouteStep[] = [];
  const legSteps = route.legs?.[0]?.steps ?? [];
  for (const s of legSteps) {
    const modifier = String(s.maneuver?.modifier ?? '');
    const type = String(s.maneuver?.type ?? '');
    let maneuverType: RouteStep['maneuverType'] = 'straight';
    if (type === 'arrive') {
      maneuverType = 'arrive';
    } else if (modifier.includes('slight left')) {
      maneuverType = 'slight_left';
    } else if (modifier.includes('slight right')) {
      maneuverType = 'slight_right';
    } else if (modifier.includes('left')) {
      maneuverType = 'left';
    } else if (modifier.includes('right')) {
      maneuverType = 'right';
    }

    const dist = Math.round(s.distance);
    let instruction: string;
    if (maneuverType === 'arrive') {
      instruction = 'You have arrived';
    } else if (maneuverType === 'left' || maneuverType === 'slight_left') {
      instruction = dist <= 12 ? 'Turn left now' : `In ${dist} metres turn left`;
    } else if (maneuverType === 'right' || maneuverType === 'slight_right') {
      instruction = dist <= 12 ? 'Turn right now' : `In ${dist} metres turn right`;
    } else {
      instruction = `Continue straight for ${dist} metres`;
    }

    steps.push({
      instruction,
      distanceMeters: s.distance,
      durationSeconds: s.duration,
      latitude: s.maneuver.location[1],
      longitude: s.maneuver.location[0],
      maneuverType,
    });
  }

  console.log(
    `[NAV] ROUTE provider=${usedProvider} distance=${Math.round(route.distance)} steps=${steps.length}`
  );

  return {
    mode: 'online',
    totalDistanceMeters: route.distance,
    estimatedDurationSeconds: route.duration,
    polyline: route.geometry.coordinates,
    steps,
  };
}

