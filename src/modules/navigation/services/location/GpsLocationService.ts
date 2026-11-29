import Geolocation, {
  GeoError,
  GeoPosition,
} from 'react-native-geolocation-service';
import type { GpsCoordinate } from '../../types/navigation.types';

function toGpsCoordinate(position: GeoPosition): GpsCoordinate {
  return {
    latitude: position.coords.latitude,
    longitude: position.coords.longitude,
    accuracyMeters:
      typeof position.coords.accuracy === 'number'
        ? position.coords.accuracy
        : null,
    headingDegrees:
      typeof position.coords.heading === 'number' && position.coords.heading >= 0
        ? position.coords.heading
        : null,
    speedMetersPerSec:
      typeof position.coords.speed === 'number' && position.coords.speed >= 0
        ? position.coords.speed
        : null,
    timestamp: position.timestamp,
  };
}

export interface GpsWatchCallbacks {
  onLocation: (coord: GpsCoordinate) => void;
  onError?: (errorMessage: string) => void;
}

/**
 * Real-time Android GPS service using device GPS / Fused Location Provider.
 * Never uses IP-based geolocation or hardcoded coordinates.
 */
export class GpsLocationService {
  private watchId: number | null = null;

  getCurrentLocation(): Promise<GpsCoordinate> {
    return new Promise((resolve, reject) => {
      Geolocation.getCurrentPosition(
        position => resolve(toGpsCoordinate(position)),
        (error: GeoError) => reject(new Error(error.message)),
        {
          enableHighAccuracy: true,
          accuracy: { android: 'high' },
          timeout: 15000,
          maximumAge: 5000,
          showLocationDialog: true,
        },
      );
    });
  }

  startWatching({ onLocation, onError }: GpsWatchCallbacks): void {
    this.stopWatching();
    this.watchId = Geolocation.watchPosition(
      position => {
        onLocation(toGpsCoordinate(position));
      },
      (error: GeoError) => {
        onError?.(error.message);
      },
      {
        enableHighAccuracy: true,
        accuracy: { android: 'high' },
        distanceFilter: 2,
        interval: 2000,
        fastestInterval: 1000,
        showLocationDialog: true,
      },
    );
  }

  stopWatching(): void {
    if (this.watchId !== null) {
      Geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
  }
}

