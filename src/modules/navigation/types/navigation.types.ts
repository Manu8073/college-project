/**
 * Core data types for pedestrian navigation, GPS tracking, and route state.
 */

export type NavigationMode = 'offline' | 'online';

export type NavigationStatus =
  | 'idle'
  | 'initializing'
  | 'listening_destination'
  | 'confirming_destination'
  | 'calculating_route'
  | 'navigating'
  | 'rerouting'
  | 'arrived'
  | 'error';

export interface GpsCoordinate {
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  headingDegrees: number | null;
  speedMetersPerSec: number | null;
  timestamp: number;
}

export interface DestinationPlace {
  id: string;
  name: string;
  category?: string;
  latitude: number;
  longitude: number;
  distanceMeters?: number;
}

export interface RouteStep {
  instruction: string;
  distanceMeters: number;
  durationSeconds: number;
  latitude: number;
  longitude: number;
  maneuverType: 'straight' | 'left' | 'right' | 'slight_left' | 'slight_right' | 'arrive';
}

export interface PedestrianRoute {
  mode: NavigationMode;
  totalDistanceMeters: number;
  estimatedDurationSeconds: number;
  polyline: Array<[number, number]>; // [longitude, latitude] for MapLibre GeoJSON
  steps: RouteStep[];
}

export interface OfflineMapStatus {
  isKarwarReady: boolean;
  isDownloading: boolean;
  downloadProgressPercent: number;
  errorMessage: string | null;
}

