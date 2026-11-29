import type { ReactNode } from 'react';
import type { GpsCoordinate, NavigationStatus } from './navigation.types';

/**
 * Shared SOS service contract provided by the main Blind-Person Assistance Application.
 * The navigation module never implements its own duplicate SOS backend; it delegates
 * emergency calls and location SMS to this shared interface.
 */
export interface SosServiceInterface {
  /** Trigger an emergency call + SMS with the latest known GPS location (if available). */
  triggerSos: (currentLocation: GpsCoordinate | null) => Promise<{
    callInitiated: boolean;
    smsInitiated: boolean;
    errorMessage?: string;
  }>;
  /** Optional check to see if an emergency contact has been configured in the main app. */
  hasEmergencyContact?: () => Promise<boolean>;
}

/**
 * Payload passed when the main app's voice assistant recognizes "Open navigation"
 * (optionally with an initial spoken destination).
 */
export interface VoiceHandoffPayload {
  triggeredByCommand: string;
  initialDestinationQuery?: string;
}

export interface NavigationCompletionResult {
  reason: 'arrived' | 'user_stopped' | 'cancelled' | 'error';
  message?: string;
}

/**
 * Public props for mounting the Navigation Module inside the main application.
 */
export interface NavigationModuleProps {
  /** Shared SOS service from the main app. */
  sosService: SosServiceInterface;
  /** Optional custom global SOS button component provided by the main app. */
  renderGlobalSosButton?: () => ReactNode;
  /** Optional handoff data from the main app's voice assistant. */
  voiceHandoff?: VoiceHandoffPayload;
  /** Called whenever navigation status changes so the main app can stay aware. */
  onStatusChange?: (status: NavigationStatus) => void;
  /** Optional custom camera preview slot rendered in split view when obstacleMode is on. */
  renderCameraSlot?: () => ReactNode;
  /** Whether obstacle camera preview is shown in split view (default true). */
  obstacleMode?: boolean;
  /** Single-owner STT callbacks delegated to main app VoiceController. */
  listenOnce?: (timeoutMs?: number) => Promise<string>;
  listenCandidates?: (timeoutMs?: number) => Promise<string[]>;
  cancelListen?: () => Promise<void> | void;
  recreateRecognizer?: () => Promise<void>;
  /** Start/stop obstacle detection stream using main app CameraService + ObstacleModule. */
  onStartObstacleScan?: () => void;
  onStopObstacleScan?: () => void;
  /** Pause obstacle mode, read text via CameraService OCR, then resume obstacle mode. */
  onReadTextDuringNav?: () => Promise<void>;
  /** Called when the user ends navigation and wants to return to the main app. */
  onNavigationEnd: (result: NavigationCompletionResult) => void;
}

