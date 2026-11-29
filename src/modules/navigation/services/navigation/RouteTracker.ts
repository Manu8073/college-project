import type {
  DestinationPlace,
  GpsCoordinate,
  PedestrianRoute,
  RouteStep,
} from '../../types/navigation.types';
import {
  calculateDistanceMeters,
  distanceToPolylineMeters,
  isGpsAccuracyWeak,
} from '../../utils/geoUtils';

const ARRIVAL_RADIUS_METERS = 15;
const STEP_ADVANCE_RADIUS_METERS = 18;
const OFF_ROUTE_THRESHOLD_METERS = 35;
const OFF_ROUTE_CONSECUTIVE_REQUIRED = 2;
const REROUTE_COOLDOWN_MS = 15000;
const POOR_GPS_NOTICE_COOLDOWN_MS = 60000;
const MAX_ACCURACY_FOR_ARRIVAL_METERS = 40;

export type RouteTrackerEvent =
  | { type: 'gps_poor'; accuracyMeters: number | null }
  | { type: 'gps_recovered'; accuracyMeters: number | null }
  | { type: 'arrived'; distanceMeters: number }
  | { type: 'step_changed'; stepIndex: number; step: RouteStep }
  | { type: 'off_route'; distanceFromRouteMeters: number };

/**
 * Tracks live GPS progress along an active pedestrian route, handling
 * step progression, off-route detection, poor-GPS suppression, and arrival.
 */
export class RouteTracker {
  private route: PedestrianRoute | null = null;
  private destination: DestinationPlace | null = null;
  private currentStepIndex = 0;
  private offRouteStreak = 0;
  private lastRerouteAt = 0;
  private isGpsPoor = false;
  private lastPoorGpsNoticeAt = 0;
  private hasArrived = false;

  start(route: PedestrianRoute, destination: DestinationPlace): void {
    this.route = route;
    this.destination = destination;
    this.currentStepIndex = 0;
    this.offRouteStreak = 0;
    this.hasArrived = false;
  }

  reset(): void {
    this.route = null;
    this.destination = null;
    this.currentStepIndex = 0;
    this.offRouteStreak = 0;
    this.lastRerouteAt = 0;
    this.isGpsPoor = false;
    this.lastPoorGpsNoticeAt = 0;
    this.hasArrived = false;
  }

  getCurrentStepIndex(): number {
    return this.currentStepIndex;
  }

  /**
   * Evaluates a new GPS coordinate against the active route.
   * Returns ordered events to speak / vibrate.
   */
  evaluate(coord: GpsCoordinate, now = Date.now()): RouteTrackerEvent[] {
    if (!this.route || !this.destination || this.hasArrived) {
      return [];
    }

    const events: RouteTrackerEvent[] = [];
    const weakGps = isGpsAccuracyWeak(coord);

    if (weakGps) {
      if (!this.isGpsPoor && now - this.lastPoorGpsNoticeAt >= POOR_GPS_NOTICE_COOLDOWN_MS) {
        this.isGpsPoor = true;
        this.lastPoorGpsNoticeAt = now;
        events.push({ type: 'gps_poor', accuracyMeters: coord.accuracyMeters });
      } else {
        this.isGpsPoor = true;
      }
      // Reset off-route streak while GPS is unreliable to prevent false reroutes
      this.offRouteStreak = 0;
    } else if (this.isGpsPoor) {
      this.isGpsPoor = false;
      events.push({ type: 'gps_recovered', accuracyMeters: coord.accuracyMeters });
    }

    // 1. Check arrival at destination (allow slightly wider accuracy than turn threshold)
    const distToDest = calculateDistanceMeters(
      coord.latitude,
      coord.longitude,
      this.destination.latitude,
      this.destination.longitude,
    );
    const accuracyOkForArrival =
      coord.accuracyMeters !== null &&
      coord.accuracyMeters <= MAX_ACCURACY_FOR_ARRIVAL_METERS;

    if (distToDest <= ARRIVAL_RADIUS_METERS && accuracyOkForArrival) {
      this.hasArrived = true;
      events.push({ type: 'arrived', distanceMeters: distToDest });
      return events;
    }

    // Skip turn/off-route checks while GPS accuracy is poor
    if (weakGps) {
      return events;
    }

    // 2. Check off-route distance against route polyline
    const distFromRoute = distanceToPolylineMeters(
      coord.latitude,
      coord.longitude,
      this.route.polyline,
    );
    if (distFromRoute > OFF_ROUTE_THRESHOLD_METERS) {
      this.offRouteStreak += 1;
      if (
        this.offRouteStreak >= OFF_ROUTE_CONSECUTIVE_REQUIRED &&
        now - this.lastRerouteAt >= REROUTE_COOLDOWN_MS
      ) {
        this.lastRerouteAt = now;
        this.offRouteStreak = 0;
        events.push({
          type: 'off_route',
          distanceFromRouteMeters: distFromRoute,
        });
        return events;
      }
    } else {
      this.offRouteStreak = 0;
    }

    // 3. Advance route step when approaching the next waypoint
    const steps = this.route.steps;
    if (this.currentStepIndex + 1 < steps.length) {
      const nextStep = steps[this.currentStepIndex + 1];
      const distToNext = calculateDistanceMeters(
        coord.latitude,
        coord.longitude,
        nextStep.latitude,
        nextStep.longitude,
      );
      if (distToNext <= STEP_ADVANCE_RADIUS_METERS) {
        this.currentStepIndex += 1;
        events.push({
          type: 'step_changed',
          stepIndex: this.currentStepIndex,
          step: nextStep,
        });
      }
    }

    return events;
  }
}

