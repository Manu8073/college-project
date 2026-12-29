import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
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
import {
  resolveChoiceWithRetry,
  resolveYesNoWithRetry,
} from '../services/voice/navigationVoiceChoice';
import { AccessibleMap } from '../components/AccessibleMap';
import { DownloadStatusBanner } from '../components/DownloadStatusBanner';
import { HapticFeedbackService } from '../services/feedback/HapticFeedbackService';
import { RouteTracker } from '../services/navigation/RouteTracker';
import { MicOrb } from '../../../ui/MicOrb';
import { useTheme } from '../../../ui/theme';

/**
 * Accessible primary screen for the Navigation Module.
 * Uses online Speech-to-Text (Android SpeechRecognizer) for accurate destination
 * & command recognition while keeping all Karwar routing & guidance 100% offline.
 */
export function NavigationScreen({
  sosService: _sosService,
  renderGlobalSosButton: _renderGlobalSosButton,
  voiceHandoff,
  renderCameraSlot,
  obstacleMode = true,
  listenOnce,
  listenCandidates,
  cancelListen,
  recreateRecognizer,
  getLastNavListenMeta,
  resumeWakeAfterNavFlow,
  setPendingNavQuestion,
  clearPendingNavQuestion,
  listenForPendingNavQuestion,
  hasPendingNavQuestion,
  onMicButtonPress,
  onStartObstacleScan,
  onStopObstacleScan,
  onReadTextDuringNav,
  onStatusChange,
  onNavigationEnd,
  theme,
  reduceMotion = false,
  vibrationEnabled = true,
}: NavigationModuleProps) {
  const fallbackTheme = useTheme();
  const t = theme ?? fallbackTheme;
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
  const [choicePageOffset, setChoicePageOffset] = useState(0);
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
  const listChoiceRef = useRef<DestinationPlace | null>(null);
  const hazardInterruptedRef = useRef(false);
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
      if (priority === 'critical' && voiceFlowLockRef.current) {
        hazardInterruptedRef.current = true;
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
            : 'GPS ready. Say where you want to go.';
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
    async (
      timeoutMs: number,
      skipBeep = false,
      options?: { suppressWakeRestart?: boolean; cueMode?: 'beep' | 'nav' | 'none' },
    ): Promise<{ text: string; instantEnd: boolean }> => {
      if (!listenOnce) {
        console.log('[NAV] STT_FAILED reason=no_listen_callback');
        return { text: '', instantEnd: true };
      }

      const runAttempt = async (retry: boolean): Promise<{ text: string; elapsed: number }> => {
        console.log(`[NAV] LISTEN_START timeoutMs=${timeoutMs} retry=${retry}`);
        const t0 = Date.now();
        const text = await listenOnce(timeoutMs, skipBeep, options);
        const wallElapsed = Date.now() - t0;
        const meta = getLastNavListenMeta?.();
        const elapsed = meta && meta.elapsed > 0 ? meta.elapsed : wallElapsed;
        if (text.trim().length > 0) {
          console.log(`[NAV] LISTEN_RESULT ms=${elapsed} text="${text}"`);
        } else {
          console.log(`[NAV] LISTEN_EMPTY ms=${elapsed}`);
        }
        return { text, elapsed };
      };

      const first = await runAttempt(false);
      if (confirmChoiceRef.current !== null || listChoiceRef.current !== null) {
        return { text: '', instantEnd: false };
      }
      if (first.text.trim().length > 0) {
        return { text: first.text, instantEnd: false };
      }

      if (first.elapsed < 1500) {
        console.log(`[NAV] STT_FAILED reason=early_empty ms=${first.elapsed}`);
        await recreateRecognizer?.();
        if (confirmChoiceRef.current !== null || listChoiceRef.current !== null) {
          return { text: '', instantEnd: false };
        }
        const second = await runAttempt(true);
        return {
          text: second.text,
          instantEnd: !second.text.trim() && second.elapsed < 1500,
        };
      }

      return { text: '', instantEnd: false };
    },
    [listenOnce, recreateRecognizer, getLastNavListenMeta],
  );

  const speakQuestionWithHazardResume = useCallback(async (question: string) => {
    hazardInterruptedRef.current = false;
    setInstructionText(question);
    await SpeechQueueManager.speak(question, 'normal');
    if (
      isMountedRef.current &&
      hazardInterruptedRef.current &&
      confirmChoiceRef.current === null &&
      listChoiceRef.current === null
    ) {
      hazardInterruptedRef.current = false;
      setInstructionText(question);
      await SpeechQueueManager.speak(question, 'normal');
    }
  }, []);

  const handleConfirmButton = useCallback(
    (choice: 'yes' | 'no') => {
      Vibration.vibrate(40);
      confirmChoiceRef.current = choice;
      clearPendingNavQuestion?.('button');
      void cancelListen?.();
      if (!voiceFlowLockRef.current) {
        const place = pendingConfirmPlace;
        setPendingConfirmPlace(null);
        console.log('[NAV] CONFIRM result=button');
        if (choice === 'yes' && place) {
          void startRouteToDestination(place);
        } else {
          setStatus('idle');
          announce('Destination cancelled. Say navigate to choose another place.', 'normal');
        }
      }
    },
    [announce, cancelListen, clearPendingNavQuestion, pendingConfirmPlace, startRouteToDestination],
  );

  const handleSelectDestinationButton = useCallback(
    (place: DestinationPlace) => {
      Vibration.vibrate(40);
      listChoiceRef.current = place;
      clearPendingNavQuestion?.('button');
      void cancelListen?.();
      if (!voiceFlowLockRef.current) {
        console.log('[NAV] CHOICE result=button');
        void startRouteToDestination(place);
      }
    },
    [cancelListen, clearPendingNavQuestion, startRouteToDestination],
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
          'I could not hear you. Say navigate to try again.',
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
        const sortedMatches = [...matches].sort(
          (a, b) => (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity),
        );
        setSearchResults(sortedMatches);
        setChoicePageOffset(0);
        setIsSearchOpen(true);
        listChoiceRef.current = null;

        let choiceOutcome;
        try {
          choiceOutcome = await resolveChoiceWithRetry({
            matches: sortedMatches,
            speak: speakQuestionWithHazardResume,
            listen: async () => {
              setIsListeningVoice(true);
              let text = '';
              if (setPendingNavQuestion && listenForPendingNavQuestion) {
                text = await new Promise<string>((resolve) => {
                  let settled = false;
                  const finish = (val: string) => {
                    if (settled) return;
                    settled = true;
                    resolve(val);
                  };
                  setPendingNavQuestion('choice', finish, () => finish(''));
                  void listenForPendingNavQuestion('choice', 10000).then(finish);
                });
              } else {
                const res = await listenOnceWithRetry(10000, true, {
                  suppressWakeRestart: true,
                  cueMode: 'nav',
                });
                text = res.text;
              }
              setIsListeningVoice(false);
              return text;
            },
            getButtonChoice: () => listChoiceRef.current,
            onPageChange: (offset) => setChoicePageOffset(offset),
            isMounted: () => isMountedRef.current,
          });
        } finally {
          clearPendingNavQuestion?.('done');
          resumeWakeAfterNavFlow?.();
        }

        if (choiceOutcome.outcome === 'unmounted') return;
        if (choiceOutcome.outcome === 'none') {
          console.log('[NAV] CHOICE result=none');
          setIsSearchOpen(false);
          voiceFlowLockRef.current = false;
          await runVoiceDestinationFlow();
          return;
        }
        if (choiceOutcome.outcome === 'unclear') {
          console.log('[NAV] CHOICE result=unclear');
          setStatus('idle');
          return;
        }

        console.log(`[NAV] CHOICE result=${choiceOutcome.source}`);
        setIsSearchOpen(false);
        if (choiceOutcome.source === 'name' && choiceOutcome.isWeak) {
          matches[0] = choiceOutcome.place;
        } else {
          if (choiceOutcome.source !== 'button') {
            await SpeechQueueManager.speak(
              `${choiceOutcome.place.name}. Starting navigation.`,
              'normal',
            );
          }
          await startRouteToDestination(choiceOutcome.place);
          return;
        }
      }

      const topMatch = matches[0];
      // Skip confirmation when user said "navigate to <place>" and top match is exact/strong
      if (hasInitialQuery && isStrongMatch) {
        console.log('[NAV] CONFIRM result=exact_match');
        await startRouteToDestination(topMatch);
        return;
      }

      // Ask for confirmation with both voice and big Yes / No buttons
      confirmChoiceRef.current = null;
      setPendingConfirmPlace(topMatch);
      setStatus('confirming_destination');

      let confirmOutcome;
      try {
        confirmOutcome = await resolveYesNoWithRetry({
          placeName: topMatch.name,
          speak: speakQuestionWithHazardResume,
          listen: async () => {
            setIsListeningVoice(true);
            let text = '';
            if (setPendingNavQuestion && listenForPendingNavQuestion) {
              text = await new Promise<string>((resolve) => {
                let settled = false;
                const finish = (val: string) => {
                  if (settled) return;
                  settled = true;
                  resolve(val);
                };
                setPendingNavQuestion('confirm', finish, () => finish(''));
                void listenForPendingNavQuestion('confirm', 8000).then(finish);
              });
            } else {
              const res = await listenOnceWithRetry(8000, true, {
                suppressWakeRestart: true,
                cueMode: 'nav',
              });
              text = res.text;
            }
            setIsListeningVoice(false);
            return text;
          },
          getButtonChoice: () => confirmChoiceRef.current,
          isMounted: () => isMountedRef.current,
        });
      } finally {
        clearPendingNavQuestion?.('done');
        resumeWakeAfterNavFlow?.();
      }

      if (confirmOutcome.outcome === 'unmounted') return;

      if (
        confirmOutcome.outcome === 'yes' ||
        (confirmOutcome.outcome === 'button' && confirmOutcome.choice === 'yes')
      ) {
        console.log(
          `[NAV] CONFIRM result=${confirmOutcome.outcome === 'button' ? 'button' : 'yes'}`,
        );
        setPendingConfirmPlace(null);
        await startRouteToDestination(topMatch);
      } else if (
        confirmOutcome.outcome === 'no' ||
        (confirmOutcome.outcome === 'button' && confirmOutcome.choice === 'no')
      ) {
        console.log(
          `[NAV] CONFIRM result=${confirmOutcome.outcome === 'button' ? 'button' : 'no'}`,
        );
        setPendingConfirmPlace(null);
        setStatus('idle');
        announce('Destination cancelled. Say navigate to choose another place.', 'normal');
      } else {
        console.log(`[NAV] CONFIRM result=${confirmOutcome.outcome}`);
        setStatus('idle');
        // Keep pendingConfirmPlace visible so Yes/No buttons remain active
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
    setPendingNavQuestion,
    clearPendingNavQuestion,
    listenForPendingNavQuestion,
    resumeWakeAfterNavFlow,
    startRouteToDestination,
    stopAndExit,
  ]);

  const handleInRouteVoiceCommand = useCallback(async () => {
    if (hasPendingNavQuestion?.() && onMicButtonPress) {
      await onMicButtonPress();
      return;
    }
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
      const { text: spoken } = await listenOnceWithRetry(7000);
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
    hasPendingNavQuestion,
    onMicButtonPress,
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
  const camW = 110;
  const camH = 150;

  const cameraZoneActive = Boolean(
    obstacleMode &&
    permissions.camera &&
    renderCameraSlot &&
    status === 'navigating' &&
    !isSearchOpen,
  );

  const sheetBorderStyle = t.useBorderElevation
    ? { borderTopWidth: 2, borderLeftWidth: 2, borderRightWidth: 2, borderColor: t.borderElevation }
    : {};

  const navMetaText = route
    ? `${formatDistance(route.totalDistanceMeters)} • ${Math.max(1, Math.round(route.estimatedDurationSeconds / 60))} min walk`
    : topStatusLine;

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: t.background }]}>
      {/* Full-screen MapLibre Map */}
      <View style={styles.mapFullScreen}>
        <AccessibleMap
          currentLocation={currentLocation}
          destination={destination}
          route={route}
          currentStepIndex={currentStepIndex}
        />
      </View>

      {/* Top Header Bar: Back + "Live Navigation Session" + SOS */}
      <View
        style={[
          styles.navHeader,
          {
            paddingTop: insets.top + 8,
            backgroundColor: t.surface,
            borderBottomColor: t.useBorderElevation ? t.borderElevation : t.outlineVariant,
            borderBottomWidth: t.useBorderElevation ? 2 : 1,
          },
        ]}>
        <TouchableOpacity
          style={styles.navBackBtn}
          onPress={() => stopAndExit('user_stopped', 'Navigation stopped.')}
          accessibilityRole="button"
          accessibilityLabel="Back to Home">
          <Text style={[styles.navBackGlyph, { color: t.onSurface }]} accessibilityElementsHidden>
            {'←'}
          </Text>
        </TouchableOpacity>
        <Text
          style={[styles.navHeaderTitle, { color: t.onSurface }]}
          numberOfLines={2}
          accessibilityRole="header">
          Live Navigation Session
        </Text>
        <TouchableOpacity
          style={[
            styles.navSosPill,
            t.useBorderElevation && { backgroundColor: '#D32F2F', borderWidth: 2, borderColor: '#FFFFFF' },
          ]}
          onPress={() => {
            if (vibrationEnabled) Vibration.vibrate(40);
            void _sosService.triggerSos(currentLocation);
          }}
          accessibilityRole="button"
          accessibilityLabel="Emergency SOS">
          <Text
            style={[
              styles.navSosText,
              t.useBorderElevation && { color: '#FFFFFF' },
            ]}>
            * SOS
          </Text>
        </TouchableOpacity>
      </View>

      {/* Top-left status + banners inside safe area (leaves top-right clear for camera) */}
      <View
        style={[
          styles.topLeftOverlay,
          { top: insets.top + 78, right: camW + 28 },
        ]}
        pointerEvents="box-none">
        <View
          style={[
            styles.topStatusPill,
            {
              backgroundColor: t.surface,
              borderColor: t.useBorderElevation ? t.borderElevation : t.outlineVariant,
              borderWidth: t.useBorderElevation ? 2 : 1,
            },
          ]}>
          <Text style={[styles.topStatusText, { color: t.onSurface }]} numberOfLines={2}>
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
              {permissions.microphone ? 'OK' : 'No'}) — Press to grant
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Top-right floating camera tag (110 x 150, green border, only when Navigation camera is on) */}
      {cameraZoneActive && renderCameraSlot ? (
        <View
          style={[
            styles.floatingCameraSlot,
            { top: insets.top + 78, width: camW, height: camH },
          ]}
          accessible
          accessibilityLabel="Live obstacle camera">
          <View style={styles.cameraFill}>{renderCameraSlot()}</View>
          {lastObstacleWarning ? (
            <View style={styles.obstacleBottomStrip}>
              <Text style={styles.obstacleStripText} numberOfLines={1}>
                {lastObstacleWarning}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Manual search panel fallback when search is open without results yet */}
      {isSearchOpen && searchResults.length === 0 ? (
        <View
          style={[
            styles.searchPanel,
            {
              backgroundColor: t.surface,
              borderColor: t.useBorderElevation ? t.borderElevation : t.outlineVariant,
            },
          ]}>
          <View style={styles.searchRow}>
            <TextInput
              style={[
                styles.searchInput,
                {
                  backgroundColor: t.surfaceHigh,
                  color: t.onSurface,
                  borderColor: t.outline,
                },
              ]}
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Type destination (e.g. Bus Stand)"
              placeholderTextColor={t.onSurfaceVariant}
              onSubmitEditing={handleSearchSubmit}
              accessibilityLabel="Destination search input"
            />
            <TouchableOpacity
              style={[styles.searchGoButton, { backgroundColor: t.primary }]}
              onPress={handleSearchSubmit}
              accessibilityRole="button"
              accessibilityLabel="Search destinations">
              <Text style={[styles.searchGoText, { color: t.onPrimary }]}>Go</Text>
            </TouchableOpacity>
          </View>
          {searchError ? (
            <Text style={[styles.searchErrorText, { color: t.error }]}>{searchError}</Text>
          ) : null}
        </View>
      ) : null}

      {/* Bottom sheet: Confirm Destination / Choose a Place / Active Turn-by-Turn */}
      {pendingConfirmPlace ? (
        <View
          style={[
            styles.sheetContainer,
            { backgroundColor: t.surface, paddingBottom: insets.bottom + 16 },
            sheetBorderStyle,
          ]}>
          <View style={[styles.sheetHandle, { backgroundColor: t.outlineVariant }]} />
          <Text
            style={[styles.sheetTitleCenter, { color: t.onSurface }]}
            accessibilityRole="header">
            Go to {pendingConfirmPlace.name}?
          </Text>
          <View style={styles.confirmRow}>
            <TouchableOpacity
              style={[styles.confirmButton, { backgroundColor: t.primary }]}
              onPress={() => handleConfirmButton('yes')}
              accessibilityRole="button"
              accessibilityLabel={`Yes, start navigation to ${pendingConfirmPlace.name}`}>
              <Text style={[styles.confirmButtonText, { color: t.onPrimary }]}>Yes</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.confirmButton,
                {
                  backgroundColor: t.surfaceHigh,
                  borderWidth: t.useBorderElevation ? 2 : 0,
                  borderColor: t.outline,
                },
              ]}
              onPress={() => handleConfirmButton('no')}
              accessibilityRole="button"
              accessibilityLabel="No, cancel destination">
              <Text style={[styles.confirmButtonText, { color: t.onSurface }]}>No</Text>
            </TouchableOpacity>
          </View>
          <Text style={[styles.sheetHint, { color: t.onSurfaceVariant }]}>
            Or say yes or no
          </Text>
        </View>
      ) : isSearchOpen && searchResults.length > 0 ? (
        <View
          style={[
            styles.sheetContainer,
            { backgroundColor: t.surface, paddingBottom: insets.bottom + 16 },
            sheetBorderStyle,
          ]}>
          <View style={[styles.sheetHandle, { backgroundColor: t.outlineVariant }]} />
          <Text style={[styles.sheetTitle, { color: t.onSurface }]} accessibilityRole="header">
            Which one?
          </Text>
          <FlatList
            data={searchResults.slice(choicePageOffset, choicePageOffset + 3)}
            keyExtractor={item => item.id}
            scrollEnabled={false}
            renderItem={({ item, index }) => (
              <TouchableOpacity
                style={[
                  styles.choiceRow,
                  {
                    backgroundColor: t.surfaceHigh,
                    borderWidth: t.useBorderElevation ? 2 : 0,
                    borderColor: t.outline,
                  },
                ]}
                onPress={() => handleSelectDestinationButton(item)}
                accessibilityRole="button"
                accessibilityLabel={`${index + 1}, ${item.name}${item.distanceMeters !== undefined
                  ? `, ${formatDistance(item.distanceMeters)} away`
                  : ''
                  }`}>
                <View style={[styles.choiceBadge, { backgroundColor: t.primary }]}>
                  <Text style={[styles.choiceBadgeText, { color: t.onPrimary }]}>
                    {index + 1}
                  </Text>
                </View>
                <Text style={[styles.choiceName, { color: t.onSurface }]} numberOfLines={1}>
                  {item.name}
                </Text>
                {item.distanceMeters !== undefined ? (
                  <Text style={[styles.choiceDist, { color: t.onSurfaceVariant }]}>
                    {formatDistance(item.distanceMeters)} away
                  </Text>
                ) : null}
              </TouchableOpacity>
            )}
          />
          <Text style={[styles.sheetHint, { color: t.onSurfaceVariant }]}>
            Or say a number or a name
          </Text>
        </View>
      ) : (
        <View
          style={[
            styles.sheetContainer,
            { backgroundColor: t.surface, paddingBottom: insets.bottom + 14 },
            sheetBorderStyle,
          ]}>
          <View style={[styles.sheetHandle, { backgroundColor: t.outlineVariant }]} />
          <View
            style={styles.instructionRow}
            accessible
            accessibilityRole="header"
            accessibilityLabel={`Next instruction: ${instructionText}`}>
            <View style={[styles.arrowBox, { backgroundColor: t.surfaceHigh }]}>
              <Text style={[styles.arrowIcon, { color: t.primary }]}>{maneuverArrow}</Text>
            </View>
            <View style={styles.instructionCol}>
              <Text style={[styles.instructionText, { color: t.onSurface }]} numberOfLines={2}>
                {instructionText}
              </Text>
              <Text style={[styles.navMetaText, { color: t.onSurfaceVariant }]} numberOfLines={1}>
                {navMetaText}
              </Text>
            </View>
          </View>

          {status === 'idle' ? (
            <TouchableOpacity
              style={[styles.startPill, { backgroundColor: t.primary }]}
              onPress={handleStartPress}
              accessibilityRole="button"
              accessibilityLabel="Start or choose destination">
              <Text style={[styles.startPillText, { color: t.onPrimary }]}>
                Choose destination
              </Text>
            </TouchableOpacity>
          ) : null}

          <View style={styles.controlsBar}>
            <TouchableOpacity
              style={[
                styles.actionButton,
                {
                  backgroundColor: t.surfaceHigh,
                  borderWidth: t.useBorderElevation ? 2 : 0,
                  borderColor: t.outline,
                },
              ]}
              onPress={handleRepeatPress}
              accessibilityRole="button"
              accessibilityLabel="Repeat current instruction">
              <Text style={[styles.actionGlyph, { color: t.onSurface }]} accessibilityElementsHidden>
                {'↻'}
              </Text>
              <Text style={[styles.actionText, { color: t.onSurface }]} numberOfLines={1}>
                Repeat
              </Text>
            </TouchableOpacity>

            <MicOrb
              theme={t}
              voiceState={isListeningVoice ? 'LISTENING' : 'IDLE'}
              reduceMotion={reduceMotion}
              cameraActive={cameraZoneActive}
              vibrationEnabled={vibrationEnabled}
              onPress={handleInRouteVoiceCommand}
              size={84}
            />

            <TouchableOpacity
              style={[
                styles.actionButton,
                styles.stopButton,
                t.useBorderElevation && { borderWidth: 2, borderColor: '#FFFFFF' },
              ]}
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
              <Text style={[styles.actionGlyph, { color: '#FFFFFF' }]} accessibilityElementsHidden>
                {'■'}
              </Text>
              <Text style={[styles.actionText, { color: '#FFFFFF' }]} numberOfLines={1}>
                {status === 'arrived' ? 'Done' : 'Stop'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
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
  navHeader: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingBottom: 10,
    gap: 8,
  },
  navBackBtn: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navBackGlyph: {
    fontSize: 26,
    fontWeight: '700',
  },
  navHeaderTitle: {
    flex: 1,
    fontSize: 20,
    fontWeight: '700',
    lineHeight: 24,
  },
  navSosPill: {
    minHeight: 48,
    paddingHorizontal: 14,
    borderRadius: 24,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  navSosText: {
    color: '#B91C1C',
    fontSize: 16,
    fontWeight: '700',
  },
  topLeftOverlay: {
    position: 'absolute',
    top: 8,
    left: 14,
    right: 140,
    gap: 6,
  },
  topStatusPill: {
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 10,
    shadowColor: '#0B1220',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
    elevation: 4,
  },
  topStatusText: {
    fontSize: 17,
    fontWeight: '700',
  },
  permissionBanner: {
    backgroundColor: '#991B1B',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  permissionBannerText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  floatingCameraSlot: {
    position: 'absolute',
    top: 8,
    right: 16,
    width: 110,
    height: 150,
    borderRadius: 20,
    borderWidth: 2.5,
    borderColor: '#1F8A3D',
    backgroundColor: '#000000',
    overflow: 'hidden',
  },
  cameraFill: {
    flex: 1,
  },
  obstacleBottomStrip: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  obstacleStripText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  searchPanel: {
    position: 'absolute',
    top: 86,
    left: 16,
    right: 16,
    borderRadius: 24,
    borderWidth: 1,
    padding: 14,
  },
  searchRow: {
    flexDirection: 'row',
    gap: 8,
  },
  searchInput: {
    flex: 1,
    minHeight: 56,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    fontSize: 18,
  },
  searchGoButton: {
    borderRadius: 16,
    paddingHorizontal: 20,
    justifyContent: 'center',
    minHeight: 56,
  },
  searchGoText: {
    fontSize: 17,
    fontWeight: '700',
  },
  searchErrorText: {
    fontSize: 16,
    fontWeight: '600',
    marginTop: 8,
  },
  sheetContainer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 20,
    paddingTop: 10,
    shadowColor: '#0B1220',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.14,
    shadowRadius: 16,
    elevation: 12,
  },
  sheetHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: 14,
  },
  sheetTitle: {
    fontSize: 26,
    fontWeight: '700',
    marginBottom: 12,
  },
  sheetTitleCenter: {
    fontSize: 26,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 18,
  },
  sheetHint: {
    fontSize: 17,
    fontWeight: '500',
    textAlign: 'center',
    marginTop: 12,
  },
  confirmRow: {
    flexDirection: 'row',
    gap: 12,
  },
  confirmButton: {
    flex: 1,
    height: 72,
    borderRadius: 20,
    justifyContent: 'center',
    alignItems: 'center',
  },
  confirmButtonText: {
    fontSize: 20,
    fontWeight: '700',
  },
  choiceRow: {
    minHeight: 72,
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  choiceBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choiceBadgeText: {
    fontSize: 18,
    fontWeight: '700',
  },
  choiceName: {
    flex: 1,
    fontSize: 18,
    fontWeight: '700',
  },
  choiceDist: {
    fontSize: 16,
    fontWeight: '500',
  },
  instructionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginBottom: 14,
  },
  arrowBox: {
    width: 64,
    height: 64,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  arrowIcon: {
    fontSize: 34,
    fontWeight: '800',
  },
  instructionCol: {
    flex: 1,
  },
  instructionText: {
    fontSize: 22,
    fontWeight: '700',
    lineHeight: 28,
  },
  navMetaText: {
    fontSize: 17,
    fontWeight: '500',
    marginTop: 2,
  },
  startPill: {
    minHeight: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  startPillText: {
    fontSize: 18,
    fontWeight: '700',
  },
  controlsBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  actionButton: {
    flex: 1,
    minHeight: 72,
    borderRadius: 20,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 8,
  },
  actionGlyph: {
    fontSize: 20,
    fontWeight: '700',
    marginBottom: 2,
  },
  stopButton: {
    backgroundColor: '#D32F2F',
  },
  actionText: {
    fontSize: 16,
    fontWeight: '700',
  },
});
