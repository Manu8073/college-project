import NetInfo from '@react-native-community/netinfo';
import type {
  DestinationPlace,
  GpsCoordinate,
  PedestrianRoute,
} from '../../types/navigation.types';
import { isInsideKarwar } from '../../utils/geoUtils';
import { OfflineMapManager } from './OfflineMapManager';
import { calculateOfflineKarwarRoute } from './OfflineRoutingService';
import { searchOfflineKarwarDestinations } from './OfflineSearchService';
import {
  calculateOnlinePedestrianRoute,
  searchOnlineDestinations,
} from './OnlineRoutingService';

/**
 * Unified destination search: uses local Karwar OSM index when offline/inside Karwar,
 * and falls back to online Nominatim when online outside Karwar.
 */
export async function searchDestinations(
  query: string,
  userLocation: GpsCoordinate | null,
): Promise<DestinationPlace[]> {
  const net = await NetInfo.fetch();
  const isOnline = Boolean(net.isConnected && net.isInternetReachable !== false);
  const offlineReady = OfflineMapManager.getStatus().isKarwarReady;
  const inKarwar = userLocation
    ? isInsideKarwar(userLocation.latitude, userLocation.longitude)
    : true;

  if (inKarwar && offlineReady) {
    const localResults = await searchOfflineKarwarDestinations(query, userLocation);
    if (localResults.length > 0 || !isOnline) {
      return localResults;
    }
  }

  if (!isOnline) {
    if (!offlineReady) {
      throw new Error(
        'Karwar offline map is not downloaded yet and no internet is available.',
      );
    }
    throw new Error(
      'Offline search is only available inside Karwar. Connect to the internet to search elsewhere.',
    );
  }

  return searchOnlineDestinations(query, userLocation);
}

/**
 * Unified pedestrian routing:
 * - Inside Karwar + offlineReady -> local Kotlin A* router (works with zero internet)
 * - Outside Karwar + online -> OSRM pedestrian routing
 * - Outside Karwar + offline -> refuses to generate misleading routes
 */
export async function calculatePedestrianRoute(
  start: GpsCoordinate,
  destination: DestinationPlace,
): Promise<PedestrianRoute> {
  const net = await NetInfo.fetch();
  const isOnline = Boolean(net.isConnected && net.isInternetReachable !== false);
  const offlineReady = OfflineMapManager.getStatus().isKarwarReady;

  const startInKarwar = isInsideKarwar(start.latitude, start.longitude);
  const destInKarwar = isInsideKarwar(destination.latitude, destination.longitude);

  if (startInKarwar && destInKarwar && offlineReady) {
    return calculateOfflineKarwarRoute(
      start,
      destination.latitude,
      destination.longitude,
    );
  }

  if (!isOnline) {
    if (!startInKarwar || !destInKarwar) {
      throw new Error(
        'Offline coverage is unavailable outside Karwar. Connect to the internet to navigate here.',
      );
    }
    throw new Error(
      'Karwar offline map is not downloaded yet. Connect to the internet first.',
    );
  }

  return calculateOnlinePedestrianRoute(
    start,
    destination.latitude,
    destination.longitude,
  );
}

