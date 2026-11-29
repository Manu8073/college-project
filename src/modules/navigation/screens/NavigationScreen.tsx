import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Dimensions,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NavigationModuleProps } from '../types/integration.types';
import type {
  DestinationPlace,
  GpsCoordinate,
  NavigationStatus,
  OfflineMapStatus,
  PedestrianRoute,
  RouteStep,
} from '../types/navigation.types';
import {
  ModulePermissionsState,
  requestNavigationPermissions,
} from '../utils/permissions';
import {
  formatDistance,
  isGpsAccuracyWeak,
  isInsideKarwar,
} from '../utils/geoUtils';
import { GpsLocationService } from '../services/location/GpsLocationService';
import { OfflineMapManager } from '../services/map/OfflineMapManager';
import {
  calculatePedestrianRoute,
  searchDestinations,
} from '../services/map/RoutingService';
import { SpeechQueueManager } from '../services/voice/SpeechQueueManager';
import { parseVoiceUtterance } from '../services/voice/VoiceCommandParser';
import { AccessibleMap } from '../components/AccessibleMap';
import { DownloadStatusBanner } from '../components/DownloadStatusBanner';
import { SharedSosSlot } from '../components/SharedSosSlot';
import { HapticFeedbackService } from '../services/feedback/HapticFeedbackService';
import { RouteTracker } from '../services/navigation/RouteTracker';
import { palette } from '../../../ui/colors';

/**
 * Accessible primary screen for the Navigation Module.
 * Uses online Speech-to-Text (Android SpeechRecognizer) for accurate destination
 * & command recognition while keeping all Karwar routing & guidance 100% offline.
 */
export function NavigationScreen({
  sosService,
  renderGlobalSosButton,
  voiceHandoff,
  renderCameraSlot,
  obstacleMode = true,
  listenOnce,
  listenCandidates,
  cancelListen,
  recreateRecognizer,
  onStartObstacleScan,
  onStopObstacleScan,
  onReadTextDuringNav,
  onStatusChange,
  onNavigationEnd,
}: NavigationModuleProps) {
  const [status, setStatus] = useState<NavigationStatus>('idle');
  const [permissions, setPermissions] = useState<ModulePermissionsState>({
    location: false,
    camera: false,
    microphone: false,
  });
  const [offlineStatus, setOfflineStatus] = useState<OfflineMapStatus>(
    OfflineMapManager.getStatus(),
  );
  const [instructionText, setInstructionText] = useState<string>(
    'Acquiring GPS signal...',
  );
  const [isListeningVoice, setIsListeningVoice] = useState(false);
  const [currentLocation, setCurrentLocation] = useState<GpsCoordinate | null>(
    null,
  );
  const [_gpsError, setGpsError] = useState<string | null>(null);

  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<DestinationPlace[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [destination, setDestination] = useState<DestinationPlace | null>(null);
  const [route, setRoute] = useState<PedestrianRoute | null>(null);
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const [currentManeuverType, setCurrentManeuverType] =
    useState<RouteStep['maneuverType']>('straight');
  const [pendingConfirmPlace, setPendingConfirmPlace] =
    useState<DestinationPlace | null>(null);
  const [lastObstacleWarning, _setLastObstacleWarning] = useState<string | null>(
    null,
  );
  const renderCountRef = useRef(0);
  renderCountRef.current += 1;

  const gpsServiceRef = useRef<GpsLocationService | null>(null);
  const currentLocationRef = useRef<GpsCoordinate | null>(null);
  const routeRef = useRef<PedestrianRoute | null>(null);
  const statusRef = useRef<NavigationStatus>('idle');
  const destinationRef = useRef<DestinationPlace | null>(null);
  const routeTrackerRef = useRef(new RouteTracker());
  const isReroutingRef = useRef(false);
  const lastStaleGpsWarnRef = useRef(0);
  const wasStaleGpsRef = useRef(false);
  const handoffHandledRef = useRef(false);
  const voiceFlowLockRef = useRef(false);
  const confirmChoiceRef = useRef<'yes' | 'no' | null>(null);
  const isMountedRef = useRef(true);
  const cancelListenRef = useRef(cancelListen);
  cancelListenRef.current = cancelListen;

  statusRef.current = status;
  destinationRef.current = destination;

  const announce = useCallback(
    (
      text: string,
      priority: 'critical' | 'high' | 'normal' | 'low' = 'normal',
    ) => {
      if (!isMountedRef.current) {
        return;
      }
      setInstructionText(text);
      SpeechQueueManager.speak(text, priority);
    },
    [],
  );

  useEffect(() => {
    const id = setInterval(() => {
      if (renderCountRef.current > 0) {
        console.log(`[NAV] RENDER_COUNT count=${renderCountRef.current}`);
        renderCountRef.current = 0;
      }
    }, 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    const unsubMap = OfflineMapManager.subscribe(setOfflineStatus);
    OfflineMapManager.initialize();
    return () => {
      isMountedRef.current = false;
      unsubMap();
      void cancelListenRef.current?.();
      SpeechQueueManager.clearAndStop();
      HapticFeedbackService.cancel();
    };
  }, []);

  const hasCameraSlot = Boolean(renderCameraSlot);
  useEffect(() => {
    if (obstacleMode && hasCameraSlot) {
      console.log('[NAV] CAMERA_SLOT active=true');
    }
  }, [obstacleMode, hasCameraSlot]);

  useEffect(() => {
    let active = true;
    requestNavigationPermissions().then(granted => {
      if (!active) {
        return;
      }
      setPermissions(granted);
      if (!granted.location) {
        announce(
          'Location permission is needed for GPS navigation. Please grant access.',
          'high',
        );
      }
    });
    return () => {
      active = false;
    };
  }, [announce]);

  useEffect(() => {
    if (!permissions.location) {
      return;
    }

    const gps = new GpsLocationService();
    gpsServiceRef.current = gps;

    gps
      .getCurrentLocation()
      .then(coord => {
        currentLocationRef.current = coord;
        setCurrentLocation(coord);
        setGpsError(null);
        if (!routeRef.current && !voiceFlowLockRef.current) {
          const msg = isGpsAccuracyWeak(coord)
            ? 'GPS accuracy is weak. Move to an open area if possible.'
            : 'GPS ready. Tap Start or Voice to choose a destination.';
          setInstructionText(msg);
        }
      })
      .catch(err => {
        setGpsError(err instanceof Error ? err.message : 'GPS unavailable');
      });

    gps.startWatching({
      onLocation: coord => {
        currentLocationRef.current = coord;
        setCurrentLocation(coord);
        setGpsError(null);

        if (statusRef.current !== 'navigating' || isReroutingRef.current) {
          return;
        }

        const events = routeTrackerRef.current.evaluate(coord);
        for (const ev of events) {
          switch (ev.type) {
            case 'gps_poor':
              HapticFeedbackService.poorGps();
              setGpsError('Weak GPS signal. Move to an open area if possible.');
              announce(
                'GPS signal is weak. Please move to an open area if possible.',
                'high',
              );
              break;
            case 'gps_recovered':
              setGpsError(null);
              announce('GPS signal recovered.', 'normal');
              break;
            case 'arrived': {
              const destName = destinationRef.current?.name ?? 'your destination';
              setStatus('arrived');
              setCurrentManeuverType('arrive');
              console.log('[NAV] AUTO_CAMERA_OFF reason=arrived');
              onStopObstacleScan?.();
              HapticFeedbackService.arrived();
              SpeechQueueManager.clearAndStop();
              announce(`You have arrived at ${destName}.`, 'critical');
              break;
            }
            case 'step_changed':
              setCurrentStepIndex(ev.stepIndex);
              setCurrentManeuverType(ev.step.maneuverType);
              HapticFeedbackService.vibrateForManeuver(ev.step.maneuverType);
              announce(ev.step.instruction, 'normal');
              break;
            case 'off_route': {
              const dest = destinationRef.current;
              if (!dest || isReroutingRef.current) {
                break;
              }
              isReroutingRef.current = true;
              setStatus('rerouting');
              HapticFeedbackService.rerouting();
              announce('Off route. Recalculating path.', 'high');

              calculatePedestrianRoute(coord, dest)
                .then(newRoute => {
                  if (!isMountedRef.current || statusRef.current === 'idle') {
                    return;
                  }
                  routeRef.current = newRoute;
                  setRoute(newRoute);
                  routeTrackerRef.current.start(newRoute, dest);
                  setStatus('navigating');
                  const nextInstruction =
                    newRoute.steps[0]?.instruction ??
                    `Continue toward ${dest.name}.`;
                  HapticFeedbackService.vibrateForManeuver(
                    newRoute.steps[0]?.maneuverType ?? 'straight',
                  );
                  announce(nextInstruction, 'normal');
                })
                .catch(() => {
                  if (!isMountedRef.current) {
                    return;
                  }
                  setStatus('navigating');
                  announce(
                    'Could not recalculate route. Continuing with previous path.',
                    'high',
                  );
                })
                .finally(() => {
                  isReroutingRef.current = false;
                });
              break;
            }
          }
        }
      },
      onError: message => {
        setGpsError(message);
      },
    });

    return () => {
      gps.stopWatching();
      gpsServiceRef.current = null;
    };
  }, [permissions.location, announce]);

  // Monitor GPS staleness during active navigation (once per 60s)
  useEffect(() => {
    if (status !== 'navigating') {
      wasStaleGpsRef.current = false;
      return;
    }
    const timer = setInterval(() => {
      const last = currentLocationRef.current;
      const now = Date.now();
      if (last && now - last.timestamp > 15000) {
        if (now - lastStaleGpsWarnRef.current >= 60000) {
          lastStaleGpsWarnRef.current = now;
          wasStaleGpsRef.current = true;
          HapticFeedbackService.poorGps();
          setGpsError('GPS signal lost.');
          SpeechQueueManager.speak('GPS signal lost.', 'low');
        }
      } else if (wasStaleGpsRef.current && last && now - last.timestamp <= 10000) {
        wasStaleGpsRef.current = false;
        SpeechQueueManager.speak('GPS signal recovered.', 'low');
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [status]);

  useEffect(() => {
    onStatusChange?.(status);
  }, [status, onStatusChange]);

  const startRouteToDestination = useCallback(
    async (place: DestinationPlace) => {
      const loc = currentLocationRef.current;
      if (!loc) {
        announce('Waiting for GPS location before calculating route.', 'high');
        return;
      }
      try {
        setIsSearchOpen(false);
        setStatus('calculating_route');
        setDestination(place);
        announce(`Starting navigation to ${place.name}.`, 'normal');

        const calculated = await calculatePedestrianRoute(loc, place);
        routeRef.current = calculated;
        setRoute(calculated);
        setCurrentStepIndex(0);
        setCurrentManeuverType(calculated.steps[0]?.maneuverType ?? 'straight');
        routeTrackerRef.current.start(calculated, place);
        setStatus('navigating');
        const firstStep =
          calculated.steps[0]?.instruction ?? `Walk toward ${place.name}.`;
        HapticFeedbackService.vibrateForManeuver(
          calculated.steps[0]?.maneuverType ?? 'straight',
        );
        announce(firstStep, 'normal');
        if (obstacleMode) {
          if (!permissions.camera) {
            announce(
              'Camera permission is needed for obstacle detection.',
              'high',
            );
          } else {
            console.log('[NAV] AUTO_CAMERA_ON');
            onStartObstacleScan?.();
          }
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Could not calculate route.';
        setStatus('error');
        announce(msg, 'high');
      }
    },
    [announce, obstacleMode, onStartObstacleScan, permissions.camera],
  );

  const stopAndExit = useCallback(
    (reason: 'arrived' | 'user_stopped' | 'cancelled', message: string) => {
      void cancelListen?.();
      console.log(`[NAV] AUTO_CAMERA_OFF reason=${reason}`);
      onStopObstacleScan?.();
      gpsServiceRef.current?.stopWatching();
      routeTrackerRef.current.reset();
      isReroutingRef.current = false;
      routeRef.current = null;
      setRoute(null);
      setDestination(null);
      setIsSearchOpen(false);
      setStatus('idle');
      HapticFeedbackService.cancel();
      SpeechQueueManager.clearAndStop();
      SpeechQueueManager.speak(message, 'normal');
      onNavigationEnd({ reason, message });
    },
    [cancelListen, onNavigationEnd, onStopObstacleScan],
  );

  const listenCandidatesWithRetry = useCallback(
    async (timeoutMs: number): Promise<string[]> => {
      if (!listenCandidates) {
        console.log('[NAV] STT_FAILED reason=no_listen_callback');
        return [];
      }

      const runAttempt = async (retry: boolean): Promise<{ results: string[]; elapsed: number }> => {
        console.log(`[NAV] LISTEN_START timeoutMs=${timeoutMs} retry=${retry}`);
        const t0 = Date.now();
        const results = await listenCandidates(timeoutMs);
        const elapsed = Date.now() - t0;
        if (results.length > 0) {
          console.log(`[NAV] LISTEN_RESULT ms=${elapsed} text="${results[0]}"`);
        } else {
          console.log(`[NAV] LISTEN_EMPTY ms=${elapsed}`);
        }
        return { results, elapsed };
      };

      const first = await runAttempt(false);
      if (first.results.length > 0) {
        return first.results;
      }

      if (first.elapsed < 1500) {
        console.log(`[NAV] STT_FAILED reason=early_empty ms=${first.elapsed}`);
        await recreateRecognizer?.();
        const second = await runAttempt(true);
        return second.results;
      }

      return [];
    },
    [listenCandidates, recreateRecognizer],
  );

  const listenOnceWithRetry = useCallback(
    async (timeoutMs: number): Promise<string> => {
      if (!listenOnce) {
        console.log('[NAV] STT_FAILED reason=no_listen_callback');
        return '';
      }

      const runAttempt = async (retry: boolean): Promise<{ text: string; elapsed: number }> => {
        console.log(`[NAV] LISTEN_START timeoutMs=${timeoutMs} retry=${retry}`);
        const t0 = Date.now();
        const text = await listenOnce(timeoutMs);
        const elapsed = Date.now() - t0;
        if (text.trim().length > 0) {
          console.log(`[NAV] LISTEN_RESULT ms=${elapsed} text="${text}"`);
        } else {
          console.log(`[NAV] LISTEN_EMPTY ms=${elapsed}`);
        }
        return { text, elapsed };
      };

      const first = await runAttempt(false);
      if (first.text.trim().length > 0 || confirmChoiceRef.current !== null) {
        return first.text;
      }

      if (first.elapsed < 1500) {
        console.log(`[NAV] STT_FAILED reason=early_empty ms=${first.elapsed}`);
        await recreateRecognizer?.();
        if (confirmChoiceRef.current !== null) {
          return '';
        }
        const second = await runAttempt(true);
        return second.text;
      }

      return '';
    },
    [listenOnce, recreateRecognizer],
  );

  const handleConfirmButton = useCallback(
    (choice: 'yes' | 'no') => {
      Vibration.vibrate(40);
      confirmChoiceRef.current = choice;
      void cancelListen?.();
    },
    [cancelListen],
  );

  const runVoiceDestinationFlow = useCallback(async (initialQuery?: string) => {
    if (voiceFlowLockRef.current) {
      return;
    }
    if (!permissions.microphone) {
      announce(
        'Microphone permission is required for voice commands. You can also type a destination.',
        'high',
      );
      setIsSearchOpen(true);
      return;
    }

    voiceFlowLockRef.current = true;
    setPendingConfirmPlace(null);
    confirmChoiceRef.current = null;
    try {
      const hasInitialQuery = Boolean(initialQuery && initialQuery.trim().length > 0);
      let candidates: string[];
      if (hasInitialQuery && initialQuery) {
        candidates = [initialQuery.trim()];
      } else {
        setStatus('listening_destination');
        const prompt = 'Where would you like to go?';
        setInstructionText(prompt);
        await SpeechQueueManager.speak(prompt, 'normal');

        if (!isMountedRef.current) {
          return;
        }

        setIsListeningVoice(true);
        candidates = await listenCandidatesWithRetry(10000);
        setIsListeningVoice(false);
      }

      if (!isMountedRef.current) {
        return;
      }

      if (candidates.length === 0) {
        setStatus('idle');
        announce(
          'I could not hear you. Tap the big mic or the Yes / No buttons.',
          'normal',
        );
        return;
      }

      const primarySpoken = candidates[0];
      const primaryIntent = parseVoiceUtterance(primarySpoken, false);

      if (
        primaryIntent.type === 'stop_navigation' ||
        primaryIntent.type === 'cancel_navigation'
      ) {
        stopAndExit('cancelled', 'Navigation cancelled.');
        return;
      }

      // While in destination flow, treat any reply as a place name
      let matchedQuery =
        primaryIntent.type === 'destination_query'
          ? primaryIntent.query
          : primarySpoken;
      let matches: DestinationPlace[] = [];

      for (const candidate of candidates) {
        const parsed = parseVoiceUtterance(candidate, false);
        const q = parsed.type === 'destination_query' ? parsed.query : candidate;
        const found = await searchDestinations(q, currentLocationRef.current);
        if (found.length > 0) {
          matchedQuery = q;
          matches = found;
          break;
        }
      }

      if (matches.length === 0) {
        setStatus('idle');
        setSearchQuery(matchedQuery);
        setIsSearchOpen(true);
        announce(
          `I heard ${matchedQuery}, but could not find a matching destination. Please try again or select from the list.`,
          'normal',
        );
        return;
      }

      // If multiple matches exist and the top one isn't an exact/strong match, ask to clarify
      const firstLower = matches[0].name.toLowerCase();
      const queryLower = matchedQuery.toLowerCase();
      const isStrongMatch =
        firstLower === queryLower ||
        firstLower.includes(queryLower) ||
        queryLower.includes(firstLower);

      if (matches.length >= 2 && !isStrongMatch) {
        setSearchResults(matches);
        setIsSearchOpen(true);
        setStatus('idle');
        announce(
          `I heard ${matchedQuery} and found multiple places: ${matches[0].name}, or ${matches[1].name}. Please select one or say the full name.`,
          'normal',
        );
        return;
      }

      const topMatch = matches[0];
      // Skip confirmation when user said "navigate to <place>" and top match is exact/strong
      if (hasInitialQuery && isStrongMatch) {
        console.log(`[NAV] CONFIRM result=exact_match place="${topMatch.name}"`);
        await startRouteToDestination(topMatch);
        return;
      }

      // Ask for confirmation with both voice and big Yes / No buttons
      confirmChoiceRef.current = null;
      setPendingConfirmPlace(topMatch);
      setStatus('confirming_destination');
      const confirmPrompt = `I heard ${matchedQuery}. You selected ${topMatch.name}. Should I start navigation?`;
      setInstructionText(confirmPrompt);
      await SpeechQueueManager.speak(confirmPrompt, 'normal');

      if (!isMountedRef.current) {
        return;
      }

      if (confirmChoiceRef.current === 'yes') {
        console.log('[NAV] CONFIRM result=button');
        setPendingConfirmPlace(null);
        await startRouteToDestination(topMatch);
        return;
      }
      if (confirmChoiceRef.current === 'no') {
        console.log('[NAV] CONFIRM result=no');
        setPendingConfirmPlace(null);
        setStatus('idle');
        announce('Destination cancelled. Tap Start to choose another place.', 'normal');
        return;
      }

      setIsListeningVoice(true);
      const confirmSpoken = await listenOnceWithRetry(7000);
      setIsListeningVoice(false);
      setPendingConfirmPlace(null);

      if (!isMountedRef.current) {
        return;
      }

      if (confirmChoiceRef.current === 'yes') {
        console.log('[NAV] CONFIRM result=button');
        await startRouteToDestination(topMatch);
        return;
      }
      if (confirmChoiceRef.current === 'no') {
        console.log('[NAV] CONFIRM result=no');
        setStatus('idle');
        announce('Destination cancelled. Tap Start to choose another place.', 'normal');
        return;
      }

      if (!confirmSpoken || !confirmSpoken.trim()) {
        console.log('[NAV] CONFIRM result=empty');
        setStatus('idle');
        announce(
          'I could not hear you. Tap the big mic or the Yes / No buttons.',
          'normal',
        );
        return;
      }

      const confirmIntent = parseVoiceUtterance(confirmSpoken, true);
      if (confirmIntent.type === 'confirm_yes') {
        console.log('[NAV] CONFIRM result=yes');
        await startRouteToDestination(topMatch);
      } else if (
        confirmIntent.type === 'confirm_no' ||
        confirmIntent.type === 'cancel_navigation' ||
        confirmIntent.type === 'stop_navigation'
      ) {
        console.log('[NAV] CONFIRM result=no');
        setStatus('idle');
        announce('Destination cancelled. Tap Start to choose another place.', 'normal');
      } else {
        console.log('[NAV] CONFIRM result=empty');
        setStatus('idle');
        announce(
          'I could not hear you. Tap the big mic or the Yes / No buttons.',
          'normal',
        );
      }
    } catch (err) {
      setIsListeningVoice(false);
      setPendingConfirmPlace(null);
      setStatus('idle');
      const msg =
        err instanceof Error ? err.message : 'Voice recognition error.';
      announce(msg, 'high');
      setIsSearchOpen(true);
    } finally {
      voiceFlowLockRef.current = false;
    }
  }, [
    permissions.microphone,
    announce,
    listenCandidatesWithRetry,
    listenOnceWithRetry,
    startRouteToDestination,
    stopAndExit,
  ]);

  const handleInRouteVoiceCommand = useCallback(async () => {
    if (voiceFlowLockRef.current) {
      return;
    }
    if (!permissions.microphone) {
      announce('Microphone permission is required for voice commands.', 'high');
      return;
    }
    if (status !== 'navigating') {
      await runVoiceDestinationFlow();
      return;
    }

    voiceFlowLockRef.current = true;
    try {
      setIsListeningVoice(true);
      const spoken = await listenOnceWithRetry(7000);
      setIsListeningVoice(false);

      if (/\b(read text|read|padho|odu)\b/i.test(spoken)) {
        if (onReadTextDuringNav) {
          await onReadTextDuringNav();
        }
        return;
      }

      const intent = parseVoiceUtterance(spoken, false);
      switch (intent.type) {
        case 'empty':
          announce('I did not hear a command.', 'normal');
          break;
        case 'repeat_instructions':
          announce(instructionText, 'normal');
          break;
        case 'where_am_i': {
          const loc = currentLocationRef.current;
          if (loc) {
            const area = isInsideKarwar(loc.latitude, loc.longitude)
              ? 'inside Karwar'
              : 'outside Karwar';
            announce(
              `You are ${area}, at latitude ${loc.latitude.toFixed(
                4,
              )}, longitude ${loc.longitude.toFixed(4)}.`,
              'normal',
            );
          } else {
            announce('Your GPS location is not available yet.', 'high');
          }
          break;
        }
        case 'how_far':
          if (route && destination) {
            const mins = Math.max(
              1,
              Math.round(route.estimatedDurationSeconds / 60),
            );
            announce(
              `${destination.name} is ${formatDistance(
                route.totalDistanceMeters,
              )} away, about ${mins} minutes walking.`,
              'normal',
            );
          } else {
            announce('No active route right now.', 'normal');
          }
          break;
        case 'stop_navigation':
          stopAndExit('user_stopped', 'Navigation stopped.');
          break;
        case 'cancel_navigation':
          stopAndExit('cancelled', 'Navigation cancelled.');
          break;
        default:
          announce(
            'Command not recognized. Say repeat instructions, where am I, how far, or stop navigation.',
            'normal',
          );
      }
    } catch (err) {
      setIsListeningVoice(false);
      announce(
        err instanceof Error ? err.message : 'Voice command failed.',
        'high',
      );
    } finally {
      voiceFlowLockRef.current = false;
    }
  }, [
    permissions.microphone,
    status,
    instructionText,
    route,
    destination,
    announce,
    listenOnceWithRetry,
    onReadTextDuringNav,
    runVoiceDestinationFlow,
    stopAndExit,
  ]);

  // Trigger voice destination prompt ONCE when launched via "Open navigation"
  useEffect(() => {
    if (
      voiceHandoff &&
      !handoffHandledRef.current &&
      permissions.location &&
      permissions.microphone
    ) {
      handoffHandledRef.current = true;
      runVoiceDestinationFlow(voiceHandoff.initialDestinationQuery);
    }
  }, [
    voiceHandoff,
    permissions.location,
    permissions.microphone,
    runVoiceDestinationFlow,
  ]);

  const handleStartPress = () => {
    if (permissions.microphone) {
      runVoiceDestinationFlow();
    } else {
      setIsSearchOpen(true);
      setStatus('listening_destination');
      setSearchError(null);
      announce('Enter or select a destination.', 'normal');
    }
  };

  const handleSearchSubmit = async () => {
    try {
      setSearchError(null);
      const results = await searchDestinations(
        searchQuery,
        currentLocationRef.current,
      );
      setSearchResults(results);
      if (results.length === 0) {
        setSearchError('No matching destinations found.');
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Search failed.');
    }
  };

  const handleRepeatPress = () => {
    SpeechQueueManager.speak(instructionText, 'normal');
  };

  const handleRetryPermissions = async () => {
    const granted = await requestNavigationPermissions();
    setPermissions(granted);
  };

  const topStatusLine =
    status === 'navigating' && destination
      ? `Navigating to ${destination.name}`
      : status === 'arrived' && destination
        ? `Arrived at ${destination.name}`
        : isListeningVoice
          ? 'Listening'
          : status === 'calculating_route'
            ? 'Calculating route'
            : 'Navigation ready';

  const maneuverArrow =
    currentManeuverType === 'left'
      ? '←'
      : currentManeuverType === 'slight_left'
        ? '↖'
        : currentManeuverType === 'right'
          ? '→'
          : currentManeuverType === 'slight_right'
            ? '↗'
            : currentManeuverType === 'arrive'
              ? '✓'
              : '↑';

  const insets = useSafeAreaInsets();
  const winW = Dimensions.get('window').width;
  const camW = Math.round(winW * 0.38);
  const camH = Math.round(camW * 1.25); // 4:5 ratio

  const cameraZoneActive = Boolean(
    obstacleMode &&
      permissions.camera &&
      renderCameraSlot &&
      status === 'navigating' &&
      !isSearchOpen,
  );

  return (
    <SafeAreaView style={styles.root}>
      {/* Full-screen MapLibre Map */}
      <View style={styles.mapFullScreen}>
        <AccessibleMap
          currentLocation={currentLocation}
          destination={destination}
          route={route}
          currentStepIndex={currentStepIndex}
        />
      </View>

      {/* Top-left status + banners inside safe area (leaves top-right clear for camera) */}
      <View
        style={[
          styles.topLeftOverlay,
          { top: insets.top + 8, right: camW + 16 },
        ]}
        pointerEvents="box-none">
        <View style={styles.topStatusPill}>
          <Text style={styles.topStatusText} numberOfLines={2}>
            {topStatusLine}
          </Text>
        </View>

        <DownloadStatusBanner
          status={offlineStatus}
          onRetry={() => OfflineMapManager.startDownload()}
        />

        {(!permissions.location || !permissions.camera || !permissions.microphone) && (
          <TouchableOpacity
            style={styles.permissionBanner}
            onPress={handleRetryPermissions}
            accessibilityRole="button"
            accessibilityLabel="Grant missing permissions">
            <Text style={styles.permissionBannerText}>
              Missing permissions (GPS: {permissions.location ? 'OK' : 'No'} | Cam:{' '}
              {permissions.camera ? 'OK' : 'No'} | Mic:{' '}
              {permissions.microphone ? 'OK' : 'No'}) — Tap to grant
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Top-right floating camera tag (38% width, 4:5 ratio, below status bar) */}
      {cameraZoneActive && renderCameraSlot ? (
        <View
          style={[
            styles.floatingCameraSlot,
            { top: insets.top + 8, width: camW, height: camH },
          ]}
          accessible
          accessibilityLabel="Live obstacle camera">
          <View style={styles.cameraFill}>{renderCameraSlot()}</View>
          <View style={styles.cameraOnTag}>
            <Text style={styles.cameraOnTagText}>Camera on</Text>
          </View>
          {lastObstacleWarning ? (
            <View style={styles.obstacleBottomStrip}>
              <Text style={styles.obstacleStripText} numberOfLines={1}>
                {lastObstacleWarning}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Search overlay (shown only when user asks to type or multiple places match) */}
      {isSearchOpen && (
        <View style={styles.searchPanel}>
          <View style={styles.searchRow}>
            <TextInput
              style={styles.searchInput}
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Type destination (e.g. Bus Stand)"
              placeholderTextColor="#9CA3AF"
              onSubmitEditing={handleSearchSubmit}
              accessibilityLabel="Destination search input"
            />
            <TouchableOpacity
              style={styles.searchGoButton}
              onPress={handleSearchSubmit}
              accessibilityRole="button"
              accessibilityLabel="Search destinations">
              <Text style={styles.searchGoText}>Go</Text>
            </TouchableOpacity>
          </View>
          {searchError && <Text style={styles.searchErrorText}>{searchError}</Text>}
          <FlatList
            data={searchResults.slice(0, 3)}
            keyExtractor={item => item.id}
            style={styles.resultsList}
            renderItem={({ item }) => (
              <TouchableOpacity
                style={styles.resultItem}
                onPress={() => startRouteToDestination(item)}
                accessibilityRole="button"
                accessibilityLabel={`Navigate to ${item.name}`}>
                <Text style={styles.resultName}>{item.name}</Text>
                <Text style={styles.resultMeta}>
                  {item.category ?? 'place'}
                  {item.distanceMeters !== undefined
                    ? ` • ${formatDistance(item.distanceMeters)}`
                    : ''}
                </Text>
              </TouchableOpacity>
            )}
          />
        </View>
      )}

      {/* Fixed-height bottom sheet drawn OVER the map (never resizes map) */}
      <View style={[styles.bottomSheet, { paddingBottom: insets.bottom }]}>
        <View
          style={styles.instructionCard}
          accessible
          accessibilityRole="header"
          accessibilityLabel={`Next instruction: ${instructionText}`}>
          <Text style={styles.arrowIcon}>{maneuverArrow}</Text>
          <Text style={styles.instructionText} numberOfLines={3}>
            {instructionText}
          </Text>
        </View>

        <View
          style={styles.confirmSlot}
          pointerEvents={pendingConfirmPlace ? 'auto' : 'none'}>
          {pendingConfirmPlace ? (
            <View style={styles.confirmRow}>
              <TouchableOpacity
                style={[styles.confirmButton, styles.confirmYesButton]}
                onPress={() => handleConfirmButton('yes')}
                accessibilityRole="button"
                accessibilityLabel={`Yes, start navigation to ${pendingConfirmPlace.name}`}>
                <Text style={styles.confirmButtonText}>Yes</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.confirmButton, styles.confirmNoButton]}
                onPress={() => handleConfirmButton('no')}
                accessibilityRole="button"
                accessibilityLabel="No, cancel destination">
                <Text style={styles.confirmButtonText}>No</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>

        <View style={styles.controlsBar}>
          <TouchableOpacity
            style={[styles.actionButton, styles.voiceButton]}
            onPress={handleInRouteVoiceCommand}
            accessibilityRole="button"
            accessibilityLabel="Speak voice command">
            <Text
              style={[styles.actionText, styles.voiceButtonText]}
              numberOfLines={1}
              adjustsFontSizeToFit>
              {isListeningVoice ? 'Listening' : 'Mic'}
            </Text>
          </TouchableOpacity>

          {status === 'idle' ? (
            <TouchableOpacity
              style={[styles.actionButton, styles.startButton]}
              onPress={handleStartPress}
              accessibilityRole="button"
              accessibilityLabel="Start or choose destination">
              <Text
                style={styles.actionText}
                numberOfLines={1}
                adjustsFontSizeToFit>
                Start
              </Text>
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity
            style={[styles.actionButton, styles.repeatButton]}
            onPress={handleRepeatPress}
            accessibilityRole="button"
            accessibilityLabel="Repeat current instruction">
            <Text
              style={styles.actionText}
              numberOfLines={1}
              adjustsFontSizeToFit>
              Repeat
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.actionButton, styles.stopButton]}
            onPress={() =>
              status === 'arrived'
                ? stopAndExit(
                    'arrived',
                    `Arrived at ${destination?.name ?? 'destination'}.`,
                  )
                : stopAndExit('user_stopped', 'Navigation stopped.')
            }
            accessibilityRole="button"
            accessibilityLabel={
              status === 'arrived'
                ? 'Finish navigation and return'
                : 'Stop navigation and return'
            }>
            <Text
              style={styles.actionText}
              numberOfLines={1}
              adjustsFontSizeToFit>
              {status === 'arrived' ? 'Done' : 'Stop'}
            </Text>
          </TouchableOpacity>

          <SharedSosSlot
            sosService={sosService}
            currentLocation={currentLocation}
            renderGlobalSosButton={renderGlobalSosButton}
            onSosResult={msg => announce(msg, 'critical')}
          />
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
  },
  mapFullScreen: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: '#111827',
  },
  topLeftOverlay: {
    position: 'absolute',
    top: 8,
    left: 8,
    right: 140,
    gap: 6,
  },
  topStatusPill: {
    backgroundColor: 'rgba(0, 0, 0, 0.88)',
    borderRadius: 10,
    borderWidth: 2,
    borderColor: '#FFD400',
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  topStatusText: {
    color: '#FFD400',
    fontSize: 20,
    fontWeight: '800',
  },
  permissionBanner: {
    backgroundColor: '#991B1B',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  permissionBannerText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  floatingCameraSlot: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 120,
    height: 160,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: '#16A34A',
    backgroundColor: '#000000',
    overflow: 'hidden',
  },
  cameraFill: {
    flex: 1,
  },
  cameraOnTag: {
    position: 'absolute',
    top: 4,
    left: 4,
    backgroundColor: 'rgba(22, 163, 74, 0.9)',
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  cameraOnTagText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
  },
  obstacleBottomStrip: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: '#DC2626',
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  obstacleStripText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
    textAlign: 'center',
  },
  searchPanel: {
    position: 'absolute',
    top: 76,
    left: 12,
    right: 12,
    maxHeight: 320,
    backgroundColor: '#111827',
    borderRadius: 12,
    borderWidth: 2,
    borderColor: '#FFD400',
    padding: 10,
  },
  searchRow: {
    flexDirection: 'row',
    gap: 8,
  },
  searchInput: {
    flex: 1,
    backgroundColor: '#000000',
    color: '#FFFFFF',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#FFD400',
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
  },
  searchGoButton: {
    backgroundColor: '#2563EB',
    borderRadius: 10,
    paddingHorizontal: 18,
    justifyContent: 'center',
  },
  searchGoText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
  searchErrorText: {
    color: '#FCA5A5',
    fontSize: 13,
    fontWeight: '600',
    marginTop: 6,
  },
  resultsList: {
    marginTop: 6,
  },
  resultItem: {
    minHeight: 72,
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 10,
    marginBottom: 6,
    backgroundColor: '#1F2937',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#FFD400',
  },
  resultName: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
  },
  resultMeta: {
    color: '#D1D5DB',
    fontSize: 14,
    marginTop: 2,
  },
  bottomSheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 266,
    backgroundColor: 'rgba(0, 0, 0, 0.92)',
    borderTopWidth: 2,
    borderTopColor: '#FFD400',
  },
  instructionCard: {
    height: 102,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    gap: 10,
  },
  arrowIcon: {
    color: '#FFD400',
    fontSize: 44,
    fontWeight: '800',
    width: 56,
    textAlign: 'center',
  },
  instructionText: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '800',
    lineHeight: 30,
  },
  confirmSlot: {
    height: 76,
    justifyContent: 'center',
  },
  confirmRow: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 10,
  },
  confirmButton: {
    flex: 1,
    minHeight: 72,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  confirmYesButton: {
    backgroundColor: '#16A34A',
  },
  confirmNoButton: {
    backgroundColor: '#DC2626',
  },
  confirmButtonText: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '800',
  },
  controlsBar: {
    height: 82,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    gap: 6,
  },
  actionButton: {
    flex: 1,
    minHeight: 72,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  voiceButton: {
    backgroundColor: palette.gold,
  },
  voiceButtonText: {
    color: palette.background,
  },
  startButton: {
    backgroundColor: palette.success,
  },
  repeatButton: {
    backgroundColor: palette.card,
    borderWidth: 2,
    borderColor: palette.gold,
  },
  stopButton: {
    backgroundColor: palette.danger,
  },
  actionText: {
    color: palette.text,
    fontSize: 15,
    fontWeight: '800',
  },
});
