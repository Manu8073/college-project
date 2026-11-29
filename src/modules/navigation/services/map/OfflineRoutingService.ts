import { NativeModules } from 'react-native';
import type { GpsCoordinate, PedestrianRoute } from '../../types/navigation.types';
import { KARWAR_GRAPH_PATH } from './OfflineMapManager';

/**
 * Calculates a local pedestrian walking route inside Karwar using the native
 * Kotlin A* router over the downloaded OpenStreetMap pedestrian graph.
 */
export async function calculateOfflineKarwarRoute(
  start: GpsCoordinate,
  destLat: number,
  destLon: number,
): Promise<PedestrianRoute> {
  const result = await NativeModules.OfflineRouting.calculatePedestrianRoute(
    KARWAR_GRAPH_PATH,
    start.latitude,
    start.longitude,
    destLat,
    destLon,
  );
  return result as PedestrianRoute;
}

