import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Dimensions,
  Modal,
  NativeModules,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  TurboModuleRegistry,
  Vibration,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { MicButton } from './src/ui/MicButton';
import { CameraOverlay } from './src/ui/CameraOverlay';
import { DevOverlay } from './src/ui/DevOverlay';
import { palette } from './src/ui/colors';
import { ModuleRegistry } from './src/core/ModuleRegistry';
import { VCEvent, VoiceController, VoiceState } from './src/core/VoiceController';
import { CameraHost, cameraService } from './src/core/CameraService';
import { ReadTextModule } from './src/modules/ReadTextModule';
import { CurrencyModule } from './src/modules/CurrencyModule';
import {
  ObstacleModule,
  subscribeObstacleOverlay,
  warmupObstacleDetector,
} from './src/modules/ObstacleModule';
import { NavigationModule, setNavigationActive, setNavigationLauncher } from './src/modules/NavigationModule';
import { EchoModule } from './src/modules/echo';
import { NavigationScreen } from './src/modules/navigation/screens/NavigationScreen';
import { NavigationErrorBoundary } from './src/modules/navigation/NavigationErrorBoundary';
import { SpeechQueueManager } from './src/modules/navigation/services/voice/SpeechQueueManager';
import type { NavigationCompletionResult } from './src/modules/navigation/types/integration.types';
import {
  adjustSpeechRate,
  adjustSpeechVolume,
  formatSettingsSummary,
  getAppSettings,
  loadAppSettings,
  markFirstRunDisclaimerShown,
  markWakeFirstRunShown,
  parseSettingsVoiceCommand,
  setListenWhileSpeaking,
  setSosContact,
  setVibrationSetting,
  setWakeWordEnabled,
  setWakeWordSensitivity,
  WakeSensitivity,
} from './src/core/AppSettings';
import { SosController } from './src/core/SosService';
import {
  CrashErrorBoundary,
  installGlobalErrorHandlers,
} from './src/core/CrashGuard';

const SAFETY_DISCLAIMER = 'Netra assists but does not replace your cane or guide.';

interface NavSessionState {
  active: boolean;
  destinationQuery: string | null;
}

export default function App() {
  const [voiceState, setVoiceState] = useState<VoiceState>('IDLE');
  const [events, setEvents] = useState<VCEvent[]>([]);
  const [statusText, setStatusText] = useState('NETRA Ready');
  const [lastSpoken, setLastSpoken] = useState(SAFETY_DISCLAIMER);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [hasCameraPermission, setHasCameraPermission] = useState(false);
  const [navSession, setNavSession] = useState<NavSessionState>({
    active: false,
    destinationQuery: null,
  });
  const [navObstacleMode, setNavObstacleMode] = useState(true);
  const [navStreaming, setNavStreaming] = useState(false);
  const [homeStreaming, setHomeStreaming] = useState(cameraService.isStreaming());
  const [homeCapturingPhoto, setHomeCapturingPhoto] = useState(false);
  const [homeCameraPreOpen, setHomeCameraPreOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [typingContactOpen, setTypingContactOpen] = useState(false);
  const [showDevMonitor, setShowDevMonitor] = useState(false);
  const [sosSecondsLeft, setSosSecondsLeft] = useState<number | null>(null);
  const [appSettingsState, setAppSettingsState] = useState(() => loadAppSettings());
  const [wakeEngineStatus, setWakeEngineStatus] = useState<'active' | 'disabled'>('disabled');
  const [contactNameInput, setContactNameInput] = useState(
    () => loadAppSettings().sosContact?.name ?? ''
  );
  const [contactPhoneInput, setContactPhoneInput] = useState(
    () => loadAppSettings().sosContact?.phone ?? ''
  );
  const [forceTestCrash, setForceTestCrash] = useState(false);

  const controllerRef = useRef<VoiceController | null>(null);
  const sosControllerRef = useRef<SosController | null>(null);
  const navCamFailTimerRef = useRef<NodeJS.Timeout | null>(null);
  const homePreOpenTimerRef = useRef<NodeJS.Timeout | null>(null);
  const prevHomeCamExpandedRef = useRef(false);
  const homeCamReasonRef = useRef<string>('idle');
  const navActiveRef = useRef(false);
  navActiveRef.current = navSession.active;
  const settingsOpenRef = useRef(false);
  settingsOpenRef.current = settingsOpen;

  const openSettings = useCallback((source: 'button' | 'long_press' | 'voice') => {
    console.log(`[SET] OPEN source=${source}`);
    setSettingsOpen(true);
    if (source === 'voice') {
      controllerRef.current?.speakDirect(
        'Settings. Speech speed, volume, vibration, emergency contact.',
        'NORMAL'
      );
    }
  }, []);

  const closeSettings = useCallback(() => {
    if (settingsOpenRef.current) {
      console.log('[SET] CLOSE');
      setSettingsOpen(false);
      setTypingContactOpen(false);
    }
  }, []);

  if (!sosControllerRef.current) {
    sosControllerRef.current = new SosController({
      speak: (text, priority = 'HIGH') => {
        controllerRef.current?.speakDirect(text, priority, 4);
      },
    });
  }

  const runSetEmergencyContactVoice = useCallback(async () => {
    const vc = controllerRef.current;
    if (!vc) return;
    try {
      vc.setSosNumberEntry(true);
      await vc.speakAndWait('Say the emergency phone number digits.', 'HIGH');
      const spokenDigits = await vc.listenOnce(8000);
      vc.setSosNumberEntry(false);
      const digits = spokenDigits.replace(/\D/g, '');
      if (digits.length < 7) {
        vc.speakDirect('I did not hear a valid phone number. Please try again in settings.', 'HIGH');
        return;
      }
      const spaced = digits.split('').join(' ');
      vc.setYesNoConfirming(true);
      await vc.speakAndWait(`I heard ${spaced}. Should I save this as emergency contact?`, 'HIGH');
      const confirm = await vc.listenOnce(6000);
      if (/\b(yes|yeah|ok|okay|save|confirm)\b/i.test(confirm)) {
        const updated = setSosContact({ name: 'Emergency Contact', phone: digits });
        setAppSettingsState(updated);
        setContactNameInput('Emergency Contact');
        setContactPhoneInput(digits);
        vc.speakDirect('Emergency contact saved.', 'HIGH');
      } else {
        vc.speakDirect('Emergency contact not saved.', 'NORMAL');
      }
    } finally {
      vc.setSosNumberEntry(false);
      vc.setYesNoConfirming(false);
    }
  }, []);

  if (!controllerRef.current) {
    const registry = new ModuleRegistry();
    registry.register(ReadTextModule);
    registry.register(CurrencyModule);
    registry.register(ObstacleModule);
    registry.register(NavigationModule);
    registry.register({
      id: 'settings_sos',
      intents: ['sos', 'settings'],
      async handle(ctx) {
        const lower = ctx.transcript.toLowerCase().trim();
        if (/\bset emergency contact\b/.test(lower)) {
          void runSetEmergencyContactVoice();
          return [];
        }
        if (/\b(emergency|help me)\b/.test(lower)) {
          sosControllerRef.current?.startCountdown();
          return [];
        }
        const action = parseSettingsVoiceCommand(ctx.transcript, settingsOpenRef.current);
        if (action) {
          switch (action.type) {
            case 'open_settings':
              openSettings('voice');
              return [];
            case 'close_settings':
              closeSettings();
              return [{ text: 'Closing settings.', priority: 'NORMAL', lang: 'en-IN' }];
            case 'speak_slower': {
              const s = adjustSpeechRate('slower');
              setAppSettingsState(s);
              return [{ text: 'Speech slower.', priority: 'NORMAL', lang: 'en-IN' }];
            }
            case 'speak_faster': {
              const s = adjustSpeechRate('faster');
              setAppSettingsState(s);
              return [{ text: 'Speech faster.', priority: 'NORMAL', lang: 'en-IN' }];
            }
            case 'speak_louder': {
              const s = adjustSpeechVolume('louder');
              setAppSettingsState(s);
              controllerRef.current?.setSpeechVolume(s.speechVolume);
              return [{ text: 'Speech louder.', priority: 'NORMAL', lang: 'en-IN' }];
            }
            case 'speak_softer': {
              const s = adjustSpeechVolume('softer');
              setAppSettingsState(s);
              controllerRef.current?.setSpeechVolume(s.speechVolume);
              return [{ text: 'Speech softer.', priority: 'NORMAL', lang: 'en-IN' }];
            }
            case 'stop_vibration': {
              const s = setVibrationSetting(false);
              setAppSettingsState(s);
              return [{ text: 'Vibration stopped.', priority: 'NORMAL', lang: 'en-IN' }];
            }
            case 'start_vibration': {
              const s = setVibrationSetting(true);
              setAppSettingsState(s);
              return [{ text: 'Vibration started.', priority: 'NORMAL', lang: 'en-IN' }];
            }
            case 'turn_off_wake': {
              const s = setWakeWordEnabled(false);
              setAppSettingsState(s);
              void controllerRef.current?.getWakeService().setEnabled(false);
              return [{ text: 'Wake word off.', priority: 'NORMAL', lang: 'en-IN' }];
            }
            case 'turn_on_wake': {
              const s = setWakeWordEnabled(true);
              setAppSettingsState(s);
              void controllerRef.current?.getWakeService().setEnabled(true);
              return [{ text: 'Wake word on.', priority: 'NORMAL', lang: 'en-IN' }];
            }
            case 'read_settings':
              return [{ text: formatSettingsSummary(), priority: 'NORMAL', lang: 'en-IN' }];
          }
        }
        return [];
      },
    });
    registry.register(EchoModule);
    controllerRef.current = new VoiceController(registry);
  }

  const openNavigation = useCallback((destinationQuery: string | null) => {
    console.log(`[NAV] OPEN source=launcher query="${destinationQuery ?? ''}"`);
    closeSettings();
    setNavSession({ active: true, destinationQuery });
  }, [closeSettings]);

  const handleNavigationEnd = useCallback((result: NavigationCompletionResult) => {
    console.log(`[NAV] CLOSE reason=${result.reason} message="${result.message ?? ''}"`);
    if (navCamFailTimerRef.current) {
      clearTimeout(navCamFailTimerRef.current);
      navCamFailTimerRef.current = null;
    }
    cameraService.release('nav_stop');
    setNavStreaming(false);
    setNavSession({ active: false, destinationQuery: null });
    setStatusText('NETRA Ready');
  }, []);

  useEffect(() => {
    const nativeStatus = {
      RNCNetInfo: Boolean(NativeModules.RNCNetInfo || TurboModuleRegistry.get('RNCNetInfo')),
      MLRNModule: Boolean(
        NativeModules.MLRNModule ||
          TurboModuleRegistry.get('MLRNModule') ||
          TurboModuleRegistry.get('MLRNOfflineModule')
      ),
      RNFSManager: Boolean(
        NativeModules.RNFSManager || TurboModuleRegistry.get('ReactNativeFs')
      ),
      RNFusedLocation: Boolean(
        NativeModules.RNFusedLocation || TurboModuleRegistry.get('RNFusedLocation')
      ),
      RNCSafeAreaContext: Boolean(
        NativeModules.RNCSafeAreaContext ||
          NativeModules.RNCSafeAreaProvider ||
          TurboModuleRegistry.get('RNCSafeAreaContext')
      ),
      OfflineTts: Boolean(NativeModules.OfflineTts),
      OnlineStt: Boolean(NativeModules.OnlineStt),
      OfflineRouting: Boolean(NativeModules.OfflineRouting),
    };
    console.log(`[NAV] NATIVE_CHECK ${JSON.stringify(nativeStatus)}`);

    void cameraService.ensurePermission().then((granted) => {
      setHasCameraPermission(granted);
    });
    const unsubStream = cameraService.subscribeStreamState((active) => {
      setHomeStreaming(active);
      if (active) setHomeCameraPreOpen(false);
    });
    const unsubPhoto = cameraService.subscribePhotoState((capturing) => {
      setHomeCapturingPhoto(capturing);
      if (capturing) setHomeCameraPreOpen(false);
    });
    const unsubSos = sosControllerRef.current!.subscribe(setSosSecondsLeft);
    const loaded = loadAppSettings();
    setAppSettingsState(loaded);
    controllerRef.current?.setSpeechVolume(loaded.speechVolume);
    if (!loaded.firstRunDisclaimerShown) {
      const updated = markFirstRunDisclaimerShown();
      setAppSettingsState(updated);
      controllerRef.current?.speakDirect(SAFETY_DISCLAIMER, 'HIGH', 1);
    }
    void controllerRef.current?.initWakeWord().then((ok) => {
      if (ok && !loaded.wakeFirstRunShown && loaded.wakeWordEnabled) {
        const updated = markWakeFirstRunShown();
        setAppSettingsState(updated);
        controllerRef.current?.speakDirect(
          'Say Hey Netra any time to give a command.',
          'NORMAL'
        );
      }
      // Update engine status display
      const ws = controllerRef.current?.getWakeService();
      if (ws) setWakeEngineStatus(ws.getEngineStatus());
    });

    const uninstallCrashHandlers = installGlobalErrorHandlers({
      getScreen: () => (navActiveRef.current ? 'Navigation' : 'Home'),
      onRecover: (haltLoop) => {
        cameraService.release('crash');
        sosControllerRef.current?.cancel('crash');
        controllerRef.current?.reset();
        setNavStreaming(false);
        setNavSession({ active: false, destinationQuery: null });
        setSettingsOpen(false);
        setForceTestCrash(false);
        controllerRef.current?.speakDirect(
          haltLoop ? 'Please close and reopen the app.' : 'Something went wrong. Restarting.',
          'CRITICAL',
          4
        );
      },
    });

    void warmupObstacleDetector().catch(() => {
      // Non-fatal: ObstacleModule will retry and speak error if needed when invoked
    });
    return () => {
      unsubStream();
      unsubPhoto();
      unsubSos();
      uninstallCrashHandlers();
    };
  }, []);

  useEffect(() => {
    const vc = controllerRef.current!;

    setNavigationLauncher((query) => {
      openNavigation(query);
    });

    SpeechQueueManager.setExternalHandler({
      speak: async (text, priority) => {
        if (priority === 'critical') {
          await vc.speakAndWait(text, 'CRITICAL', 4);
        } else if (priority === 'high' || priority === 'normal') {
          await vc.speakAndWait(text, 'HIGH', 1);
        } else {
          await vc.speakAndWait(text, 'NORMAL', 0);
        }
      },
      stop: () => {
        vc.stopSpeaking();
      },
    });

    const unsubscribe = vc.subscribe({
      onStateChange: (state) => {
        setVoiceState(state);
        switch (state) {
          case 'IDLE':
            setStatusText('NETRA Ready');
            break;
          case 'LISTENING':
            setDiagError(null);
            setStatusText('Listening');
            break;
          case 'PROCESSING':
            setStatusText('Thinking...');
            break;
          case 'SPEAKING':
            setStatusText('Speaking');
            break;
        }
      },
      onTranscript: (t) => {
        setStatusText(`Heard: "${t}"`);
        if (
          sosControllerRef.current?.isCountingDown() &&
          /\b(stop|cancel|abort|no)\b/i.test(t)
        ) {
          sosControllerRef.current.cancel('voice_stop');
          return;
        }
        if (/\b(detect|find|read|padho|odu|currency|money|note|rupee)\b/i.test(t)) {
          homeCamReasonRef.current = t.trim().slice(0, 24);
          setHomeCameraPreOpen(true);
          if (homePreOpenTimerRef.current) clearTimeout(homePreOpenTimerRef.current);
          homePreOpenTimerRef.current = setTimeout(() => setHomeCameraPreOpen(false), 4000);
        }
      },
      onSpeech: (text) => {
        setLastSpoken(text);
      },
      onDiagnosticError: (detail) => {
        setDiagError(detail);
      },
      onEventsChange: (evts) => {
        setEvents(evts);
      },
    });

    return () => {
      setNavigationLauncher(null);
      SpeechQueueManager.setExternalHandler(null);
      unsubscribe();
      vc.destroy();
    };
  }, [openNavigation]);

  const handleMicPress = () => {
    void controllerRef.current?.handleMicButtonPress();
  };

  const triggerCommand = (transcript: string) => {
    Vibration.vibrate(30);
    if (/\b(detect|read|currency)\b/i.test(transcript)) {
      homeCamReasonRef.current = transcript;
      setHomeCameraPreOpen(true);
      if (homePreOpenTimerRef.current) clearTimeout(homePreOpenTimerRef.current);
      homePreOpenTimerRef.current = setTimeout(() => setHomeCameraPreOpen(false), 4000);
    }
    void controllerRef.current?.runTranscript(transcript, 'en-IN');
  };

  const navSosService = useMemo(
    () => ({
      triggerSos: async () => {
        const started = sosControllerRef.current?.startCountdown() ?? false;
        return {
          callInitiated: false,
          smsInitiated: started,
          errorMessage: started ? undefined : 'No emergency contact.',
        };
      },
      hasEmergencyContact: async () => Boolean(getAppSettings().sosContact?.phone),
    }),
    []
  );

  const navListenOnce = useCallback(
    (timeoutMs?: number) => controllerRef.current!.listenOnce(timeoutMs),
    []
  );
  const navListenCandidates = useCallback(
    (timeoutMs?: number) => controllerRef.current!.listenCandidates(timeoutMs),
    []
  );
  const navCancelListen = useCallback(
    () => controllerRef.current!.cancelListening(),
    []
  );
  const navRecreateRecognizer = useCallback(
    () => controllerRef.current!.recreateRecognizer(),
    []
  );
  const navStartObstacleScan = useCallback(() => {
    if (cameraService.isStreaming?.()) {
      setNavStreaming(true);
      console.log('[NAV] CAMERA_IS_ACTIVE active=true');
      return;
    }
    if (navCamFailTimerRef.current) {
      clearTimeout(navCamFailTimerRef.current);
      navCamFailTimerRef.current = null;
    }
    let gotFirstFrame = false;
    const unsubOverlay = subscribeObstacleOverlay((state) => {
      if (state && !gotFirstFrame) {
        gotFirstFrame = true;
        console.log('[NAV] FP_FIRST_CALL');
        if (navCamFailTimerRef.current) {
          clearTimeout(navCamFailTimerRef.current);
          navCamFailTimerRef.current = null;
        }
        unsubOverlay();
      }
    });
    navCamFailTimerRef.current = setTimeout(() => {
      unsubOverlay();
      if (!gotFirstFrame) {
        console.log('[NAV] CAMERA_FAIL reason=no_fp_first_call_3s');
        controllerRef.current?.speakDirect('Obstacle camera could not start.', 'HIGH', 1);
      }
    }, 3000);

    setNavStreaming(true);
    void ObstacleModule.handle({
      transcript: 'nav_walk',
      lang: 'en-IN',
      speakCue: (text, priority, options) => {
        controllerRef.current?.speakDirect(
          text,
          priority ?? 'HIGH',
          options?.subPriority,
          options
        );
      },
      logDebug: (msg) => {
        if (__DEV__) {
          console.log(`[OBS] ${msg}`);
        }
      },
    }).then(() => {
      console.log(`[NAV] CAMERA_IS_ACTIVE active=${cameraService.isStreaming()}`);
    });
  }, []);
  const navStopObstacleScan = useCallback(() => {
    if (navCamFailTimerRef.current) {
      clearTimeout(navCamFailTimerRef.current);
      navCamFailTimerRef.current = null;
    }
    cameraService.release('nav_stop');
    setNavStreaming(false);
    console.log('[NAV] CAMERA_IS_ACTIVE active=false');
  }, []);
  const navReadTextDuringNav = useCallback(async () => {
    console.log('[NAV] READ_TEXT_PAUSE');
    cameraService.release('nav_read_text');
    setNavStreaming(false);
    await controllerRef.current?.runTranscript('read text', 'en-IN');
    await controllerRef.current?.speakAndWait('Back to navigation', 'HIGH', 1);
    console.log('[NAV] READ_TEXT_RESUME');
    if (navObstacleMode) {
      navStartObstacleScan();
    }
  }, [navObstacleMode, navStartObstacleScan]);
  const navRenderCameraSlot = useCallback(() => null, []);

  const winWidth = Dimensions.get('window').width;
  const winHeight = Dimensions.get('window').height;
  const navCamW = Math.round(winWidth * 0.38);
  const navCamH = Math.round(navCamW * 1.25);
  const homeCamH = Math.round(winHeight * 0.43);

  const homeCameraExpanded =
    !navSession.active && (homeStreaming || homeCapturingPhoto || homeCameraPreOpen);

  useEffect(() => {
    controllerRef.current?.setObstacleOrNavActive(homeStreaming || navSession.active);
    setNavigationActive(navSession.active);
    controllerRef.current?.setSosCountingDown(sosSecondsLeft !== null);
  }, [homeStreaming, navSession.active, sosSecondsLeft]);

  useEffect(() => {
    if (navSession.active) {
      prevHomeCamExpandedRef.current = false;
      return;
    }
    if (homeCameraExpanded && !prevHomeCamExpandedRef.current) {
      prevHomeCamExpandedRef.current = true;
      closeSettings();
      console.log(`[HOME] CAMERA_OPEN reason=${homeCamReasonRef.current}`);
    } else if (!homeCameraExpanded && prevHomeCamExpandedRef.current) {
      prevHomeCamExpandedRef.current = false;
      console.log('[HOME] CAMERA_CLOSE');
    }
  }, [homeCameraExpanded, navSession.active, closeSettings]);

  useEffect(() => {
    if (sosSecondsLeft !== null) {
      closeSettings();
    }
  }, [sosSecondsLeft, closeSettings]);

  return (
    <SafeAreaProvider>
      <CrashErrorBoundary
        getScreen={() => (navSession.active ? 'Navigation' : 'Home')}
        onCrash={(_err, haltLoop) => {
          cameraService.release('crash');
          sosControllerRef.current?.cancel('crash');
          controllerRef.current?.reset();
          setNavStreaming(false);
          setNavSession({ active: false, destinationQuery: null });
          setSettingsOpen(false);
          setForceTestCrash(false);
          controllerRef.current?.speakDirect(
            haltLoop ? 'Please close and reopen the app.' : 'Something went wrong. Restarting.',
            'CRITICAL',
            4
          );
        }}
      >
      <View style={styles.appRoot}>
      {forceTestCrash ? <CrashTrigger /> : null}
      {navSession.active ? (
        <NavigationErrorBoundary
          onUnavailable={() => {
            controllerRef.current?.speakDirect('Navigation is not available.', 'HIGH', 1);
            setNavSession({ active: false, destinationQuery: null });
          }}
        >
          <NavigationScreen
            sosService={navSosService}
            voiceHandoff={{
              triggeredByCommand: 'navigate',
              initialDestinationQuery: navSession.destinationQuery ?? undefined,
            }}
            obstacleMode={navObstacleMode}
            listenOnce={navListenOnce}
            listenCandidates={navListenCandidates}
            cancelListen={navCancelListen}
            recreateRecognizer={navRecreateRecognizer}
            onStartObstacleScan={navStartObstacleScan}
            onStopObstacleScan={navStopObstacleScan}
            onReadTextDuringNav={navReadTextDuringNav}
            renderCameraSlot={navRenderCameraSlot}
            onNavigationEnd={handleNavigationEnd}
          />
        </NavigationErrorBoundary>
      ) : (
        <SafeAreaView style={styles.container}>
          <StatusBar barStyle="light-content" />

          {/* Top status line + visible Settings gear button (plus long-press on status) */}
          <View style={styles.topRow}>
            <Pressable
              onLongPress={() => {
                if (__DEV__) {
                  setShowDevMonitor((v) => !v);
                }
                openSettings('long_press');
              }}
              accessibilityRole="button"
              accessibilityLabel="Netra status. Long press for settings"
              style={styles.statusContainer}
            >
              <Text style={styles.statusText} numberOfLines={1}>
                {statusText}
              </Text>
            </Pressable>
            <TouchableOpacity
              style={styles.settingsGearButton}
              onPress={() => {
                if (appSettingsState.vibrationEnabled) {
                  Vibration.vibrate(30);
                }
                openSettings('button');
              }}
              accessibilityRole="button"
              accessibilityLabel="Settings"
            >
              <Text style={styles.settingsGearIcon}>⚙️</Text>
              <Text style={styles.settingsGearText}>Settings</Text>
            </TouchableOpacity>
          </View>

          {/* Camera slot: ONLY shown when Detect, Find, Read text, or Currency is active */}
          {homeCameraExpanded ? (
            <View style={[styles.cameraWrapper, { height: homeCamH }]} />
          ) : null}

          {/* Last spoken card: large (28sp, 4 lines) when idle; compact (2 lines) when camera is open */}
          <View
            style={[
              styles.lastSpokenCard,
              !homeCameraExpanded && styles.lastSpokenCardExpanded,
            ]}
            accessible={true}
            accessibilityLabel={`Last spoken: ${lastSpoken}`}
          >
            <Text style={styles.lastSpokenLabel}>LAST SPOKEN</Text>
            <Text
              style={[
                styles.lastSpokenText,
                !homeCameraExpanded && styles.lastSpokenTextExpanded,
              ]}
              numberOfLines={homeCameraExpanded ? 2 : 4}
            >
              {lastSpoken}
            </Text>
          </View>

          {__DEV__ && showDevMonitor && diagError ? (
            <View style={styles.diagErrorBox}>
              <Text style={styles.diagErrorText}>{diagError}</Text>
            </View>
          ) : null}

          {__DEV__ && showDevMonitor ? <DevOverlay currentState={voiceState} events={events} /> : null}

          {/* Bottom controls: row of 4 buttons (min 72dp) + big Mic button BELOW */}
          <View style={styles.bottomControls}>
            <View style={styles.quickRow}>
              <TouchableOpacity
                style={styles.quickButton}
                onPress={() => triggerCommand('detect objects')}
                accessibilityRole="button"
                accessibilityLabel="Detect objects"
              >
                <Text style={styles.quickButtonText} numberOfLines={1} adjustsFontSizeToFit>
                  Detect
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.quickButton}
                onPress={() => triggerCommand('read text')}
                accessibilityRole="button"
                accessibilityLabel="Read text"
              >
                <Text style={styles.quickButtonText} numberOfLines={1} adjustsFontSizeToFit>
                  Read text
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.quickButton}
                onPress={() => triggerCommand('check currency')}
                accessibilityRole="button"
                accessibilityLabel="Check currency"
              >
                <Text style={styles.quickButtonText} numberOfLines={1} adjustsFontSizeToFit>
                  Currency
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.quickButton, styles.navQuickButton]}
                onPress={() => {
                  Vibration.vibrate(30);
                  openNavigation(null);
                }}
                accessibilityRole="button"
                accessibilityLabel="Navigate"
              >
                <Text style={[styles.quickButtonText, styles.navQuickButtonText]} numberOfLines={1} adjustsFontSizeToFit>
                  Navigate
                </Text>
              </TouchableOpacity>
            </View>

            <View style={styles.micArea}>
              <MicButton voiceState={voiceState} onPress={handleMicPress} />
            </View>
          </View>

          {/* Settings Modal (G3/G4: min 72dp rows, accessibilityLabel + value, Back button) */}
          <Modal visible={settingsOpen} transparent={true} animationType="slide">
            <View style={styles.modalBackdrop}>
              <ScrollView contentContainerStyle={styles.modalCard}>
                <Text style={styles.modalTitle}>Settings</Text>
                <Text style={styles.disclaimerText}>{SAFETY_DISCLAIMER}</Text>

                {/* Row 1: Speech speed */}
                <View
                  style={styles.settingItemRow}
                  accessible={true}
                  accessibilityLabel="Speech speed"
                  accessibilityValue={{ text: `${appSettingsState.speechRateMultiplier.toFixed(2)} times` }}
                >
                  <View style={styles.settingRowInfo}>
                    <Text style={styles.settingLabel}>Speech speed</Text>
                    <Text style={styles.settingValue}>
                      {appSettingsState.speechRateMultiplier.toFixed(2)}x
                    </Text>
                  </View>
                  <View style={styles.stepperGroup}>
                    <TouchableOpacity
                      style={styles.stepperBtn}
                      onPress={() => {
                        const s = adjustSpeechRate('slower');
                        setAppSettingsState(s);
                        controllerRef.current?.speakDirect('Speech slower.', 'NORMAL');
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="Speech speed minus"
                    >
                      <Text style={styles.stepperBtnText}>-</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.stepperBtn}
                      onPress={() => {
                        const s = adjustSpeechRate('faster');
                        setAppSettingsState(s);
                        controllerRef.current?.speakDirect('Speech faster.', 'NORMAL');
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="Speech speed plus"
                    >
                      <Text style={styles.stepperBtnText}>+</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Row 2: Volume */}
                <View
                  style={styles.settingItemRow}
                  accessible={true}
                  accessibilityLabel="Speech volume"
                  accessibilityValue={{ text: `${Math.round(appSettingsState.speechVolume * 100)} percent` }}
                >
                  <View style={styles.settingRowInfo}>
                    <Text style={styles.settingLabel}>Volume</Text>
                    <Text style={styles.settingValue}>
                      {Math.round(appSettingsState.speechVolume * 100)}%
                    </Text>
                  </View>
                  <View style={styles.stepperGroup}>
                    <TouchableOpacity
                      style={styles.stepperBtn}
                      onPress={() => {
                        const s = adjustSpeechVolume('softer');
                        setAppSettingsState(s);
                        controllerRef.current?.setSpeechVolume(s.speechVolume);
                        controllerRef.current?.speakDirect('Speech softer.', 'NORMAL');
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="Volume minus"
                    >
                      <Text style={styles.stepperBtnText}>-</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.stepperBtn}
                      onPress={() => {
                        const s = adjustSpeechVolume('louder');
                        setAppSettingsState(s);
                        controllerRef.current?.setSpeechVolume(s.speechVolume);
                        controllerRef.current?.speakDirect('Speech louder.', 'NORMAL');
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="Volume plus"
                    >
                      <Text style={styles.stepperBtnText}>+</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Row 3: Vibration */}
                <View
                  style={styles.settingItemRow}
                  accessible={true}
                  accessibilityLabel="Vibration"
                  accessibilityValue={{ text: appSettingsState.vibrationEnabled ? 'On' : 'Off' }}
                >
                  <View style={styles.settingRowInfo}>
                    <Text style={styles.settingLabel}>Vibration</Text>
                    <Text style={styles.settingValue}>
                      {appSettingsState.vibrationEnabled ? 'On' : 'Off'}
                    </Text>
                  </View>
                  <Switch
                    value={appSettingsState.vibrationEnabled}
                    onValueChange={(v) => {
                      const next = setVibrationSetting(v);
                      setAppSettingsState(next);
                      controllerRef.current?.speakDirect(
                        v ? 'Vibration started.' : 'Vibration stopped.',
                        'NORMAL'
                      );
                    }}
                    accessibilityLabel="Toggle vibration"
                  />
                </View>

                {/* Row 4: Obstacle camera while navigating */}
                <View
                  style={styles.settingItemRow}
                  accessible={true}
                  accessibilityLabel="Obstacle camera while navigating"
                  accessibilityValue={{ text: navObstacleMode ? 'On' : 'Off' }}
                >
                  <View style={styles.settingRowInfo}>
                    <Text style={styles.settingLabel}>Navigation camera</Text>
                    <Text style={styles.settingValue}>{navObstacleMode ? 'On' : 'Off'}</Text>
                  </View>
                  <Switch
                    value={navObstacleMode}
                    onValueChange={setNavObstacleMode}
                    accessibilityLabel="Toggle obstacle camera while navigating"
                  />
                </View>

                {/* Row 4b: Hey Netra wake word */}
                <View
                  style={styles.settingItemRow}
                  accessible={true}
                  accessibilityLabel="Hey Netra"
                  accessibilityValue={{ text: appSettingsState.wakeWordEnabled ? 'On' : 'Off' }}
                >
                  <View style={styles.settingRowInfo}>
                    <Text style={styles.settingLabel}>Hey Netra</Text>
                    <Text style={[
                      styles.settingValue,
                      wakeEngineStatus === 'active' && { color: palette.gold },
                    ]}>
                      {wakeEngineStatus === 'active' ? 'Listening for Hey Netra' : 'Off'}
                    </Text>
                    <Text style={styles.settingNote}>
                      Listens on the phone only while the app is open. Android shows a mic indicator.
                    </Text>
                  </View>
                  <Switch
                    value={appSettingsState.wakeWordEnabled}
                    onValueChange={(v) => {
                      const next = setWakeWordEnabled(v);
                      setAppSettingsState(next);
                      const ctrl = controllerRef.current;
                      if (!ctrl) return;
                      void ctrl.getWakeService().setEnabled(v).then(() => {
                        const status = ctrl.getWakeService().getEngineStatus();
                        setWakeEngineStatus(status);
                        if (v) {
                          if (status === 'active') {
                            ctrl.speakDirect('Wake word on.', 'NORMAL');
                          } else {
                            setAppSettingsState(setWakeWordEnabled(false));
                          }
                        } else {
                          ctrl.speakDirect('Wake word off.', 'NORMAL');
                        }
                      });
                    }}
                    accessibilityLabel="Toggle Hey Netra wake word"
                  />
                </View>

                {/* Row 4c: Wake word sensitivity */}
                <View
                  style={styles.settingItemRow}
                  accessible={true}
                  accessibilityLabel="Wake word sensitivity"
                  accessibilityValue={{ text: appSettingsState.wakeWordSensitivity }}
                >
                  <View style={styles.settingRowInfo}>
                    <Text style={styles.settingLabel}>Wake word sensitivity</Text>
                    <Text style={styles.settingValue}>
                      {appSettingsState.wakeWordSensitivity.charAt(0).toUpperCase() +
                        appSettingsState.wakeWordSensitivity.slice(1)}
                    </Text>
                  </View>
                  <View style={styles.stepperGroup}>
                    {(['low', 'medium', 'high'] as WakeSensitivity[]).map((lvl) => (
                      <TouchableOpacity
                        key={lvl}
                        style={[
                          styles.stepperBtn,
                          appSettingsState.wakeWordSensitivity === lvl && {
                            backgroundColor: palette.gold,
                          },
                        ]}
                        onPress={() => {
                          const next = setWakeWordSensitivity(lvl);
                          setAppSettingsState(next);
                          controllerRef.current?.speakDirect(`Sensitivity ${lvl}.`, 'NORMAL');
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={`Wake word sensitivity ${lvl}`}
                      >
                        <Text
                          style={[
                            styles.stepperBtnText,
                            appSettingsState.wakeWordSensitivity === lvl && {
                              color: palette.background,
                            },
                          ]}
                        >
                          {lvl[0].toUpperCase()}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>

                {/* Row 4d: Listen while speaking */}
                <View
                  style={styles.settingItemRow}
                  accessible={true}
                  accessibilityLabel="Listen while speaking"
                  accessibilityValue={{ text: appSettingsState.listenWhileSpeaking ? 'On' : 'Off' }}
                >
                  <View style={styles.settingRowInfo}>
                    <Text style={styles.settingLabel}>Listen while speaking</Text>
                    <Text style={styles.settingValue}>
                      {appSettingsState.listenWhileSpeaking ? 'On' : 'Off'}
                    </Text>
                  </View>
                  <Switch
                    value={appSettingsState.listenWhileSpeaking}
                    onValueChange={(v) => {
                      const next = setListenWhileSpeaking(v);
                      setAppSettingsState(next);
                      controllerRef.current?.speakDirect(
                        v ? 'Listen while speaking on.' : 'Listen while speaking off.',
                        'NORMAL'
                      );
                    }}
                    accessibilityLabel="Toggle listen while speaking"
                  />
                </View>

                {/* Row 5: Emergency contact */}
                <View
                  style={styles.settingContactCard}
                  accessible={true}
                  accessibilityLabel="Emergency contact"
                  accessibilityValue={{
                    text: appSettingsState.sosContact
                      ? `${appSettingsState.sosContact.name}, ${appSettingsState.sosContact.phone}`
                      : 'Not set',
                  }}
                >
                  <Text style={styles.settingLabel}>Emergency contact</Text>
                  <Text style={styles.settingValue}>
                    {appSettingsState.sosContact
                      ? `${appSettingsState.sosContact.name} (${appSettingsState.sosContact.phone})`
                      : 'Not set'}
                  </Text>
                  <View style={styles.settingBtnRow}>
                    <TouchableOpacity
                      style={styles.settingSmallBtn}
                      onPress={() => {
                        closeSettings();
                        void runSetEmergencyContactVoice();
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="Set emergency contact by voice"
                    >
                      <Text style={styles.settingSmallBtnText}>Set by voice</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.settingSmallBtn}
                      onPress={() => setTypingContactOpen((v) => !v)}
                      accessibilityRole="button"
                      accessibilityLabel="Type emergency contact"
                    >
                      <Text style={styles.settingSmallBtnText}>Type</Text>
                    </TouchableOpacity>
                  </View>

                  {typingContactOpen ? (
                    <View>
                      <TextInput
                        style={styles.inputField}
                        value={contactNameInput}
                        onChangeText={setContactNameInput}
                        placeholder="Contact Name"
                        placeholderTextColor={palette.secondaryText}
                        accessibilityLabel="Emergency contact name"
                      />
                      <TextInput
                        style={styles.inputField}
                        value={contactPhoneInput}
                        onChangeText={setContactPhoneInput}
                        placeholder="Phone Number"
                        placeholderTextColor={palette.secondaryText}
                        keyboardType="phone-pad"
                        accessibilityLabel="Emergency contact phone number"
                      />
                      <View style={styles.settingBtnRow}>
                        <TouchableOpacity
                          style={styles.settingSmallBtn}
                          onPress={() => {
                            const digits = contactPhoneInput.replace(/[^\d+]/g, '');
                            if (digits.length < 7) {
                              controllerRef.current?.speakDirect(
                                'Enter a valid phone number.',
                                'HIGH'
                              );
                              return;
                            }
                            const next = setSosContact({
                              name: contactNameInput.trim() || 'Emergency Contact',
                              phone: digits,
                            });
                            setAppSettingsState(next);
                            setTypingContactOpen(false);
                            controllerRef.current?.speakDirect('Emergency contact saved.', 'NORMAL');
                          }}
                          accessibilityRole="button"
                          accessibilityLabel="Save emergency contact"
                        >
                          <Text style={styles.settingSmallBtnText}>Save</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={styles.settingDangerBtn}
                          onPress={() => {
                            const next = setSosContact(null);
                            setAppSettingsState(next);
                            setContactNameInput('');
                            setContactPhoneInput('');
                          }}
                          accessibilityRole="button"
                          accessibilityLabel="Clear emergency contact"
                        >
                          <Text style={styles.settingSmallBtnText}>Clear</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ) : null}
                </View>

                {/* Row 6: Test SOS countdown (cancel only) */}
                <TouchableOpacity
                  style={styles.settingActionRow}
                  onPress={() => {
                    closeSettings();
                    sosControllerRef.current?.startCountdown();
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Test SOS countdown"
                >
                  <Text style={styles.settingLabel}>Test SOS countdown (cancel only)</Text>
                </TouchableOpacity>

                {__DEV__ && showDevMonitor ? (
                  <TouchableOpacity
                    style={[styles.settingDangerBtn, { minHeight: 72, marginBottom: 12 }]}
                    onPress={() => setForceTestCrash(true)}
                    accessibilityRole="button"
                    accessibilityLabel="Trigger test error"
                  >
                    <Text style={styles.settingSmallBtnText}>Trigger Test Error</Text>
                  </TouchableOpacity>
                ) : null}

                <TouchableOpacity
                  style={styles.modalCloseButton}
                  onPress={closeSettings}
                  accessibilityRole="button"
                  accessibilityLabel="Back to Home"
                >
                  <Text style={styles.modalCloseText}>Back</Text>
                </TouchableOpacity>
              </ScrollView>
            </View>
          </Modal>
        </SafeAreaView>
      )}

      {/* Single CameraHost mounted once for both Home (when active) and Navigation */}
      <View
        pointerEvents="none"
        style={
          navSession.active
            ? navStreaming
              ? [styles.navFloatingCameraHost, { width: navCamW, height: navCamH }]
              : styles.navHiddenCameraHost
            : homeCameraExpanded
              ? [styles.homeFloatingCameraHost, { height: homeCamH }]
              : styles.navHiddenCameraHost
        }
      >
        <CameraHost hasPermission={hasCameraPermission} style={styles.cameraArea}>
          <CameraOverlay />
        </CameraHost>
        {navSession.active && navStreaming ? (
          <View style={styles.navCamBadge}>
            <Text style={styles.navCamBadgeText}>Camera on</Text>
          </View>
        ) : null}
      </View>

      {/* Full-screen tap-to-cancel overlay during 5s SOS countdown */}
      {sosSecondsLeft !== null ? (
        <Pressable
          style={styles.sosOverlay}
          onPress={() => {
            Vibration.vibrate(40);
            sosControllerRef.current?.cancel('screen_tap');
          }}
          accessibilityRole="button"
          accessibilityLabel={`Sending emergency alert in ${sosSecondsLeft} seconds. Tap anywhere to cancel`}
        >
          <Text style={styles.sosOverlayTitle}>SOS in {sosSecondsLeft}s</Text>
          <Text style={styles.sosOverlaySub}>Tap anywhere or say Stop to cancel</Text>
        </Pressable>
      ) : null}
    </View>
    </CrashErrorBoundary>
    </SafeAreaProvider>
  );
}

function CrashTrigger(): React.ReactElement {
  throw new Error('Debug test crash');
}

const styles = StyleSheet.create({
  appRoot: {
    flex: 1,
    backgroundColor: palette.background,
  },
  homeFloatingCameraHost: {
    position: 'absolute',
    top: 112,
    left: 14,
    right: 14,
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: palette.gold,
  },
  navFloatingCameraHost: {
    position: 'absolute',
    top: 40,
    right: 8,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: palette.success,
  },
  navCamBadge: {
    position: 'absolute',
    top: 4,
    left: 4,
    backgroundColor: palette.card,
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  navCamBadgeText: {
    color: palette.text,
    fontSize: 10,
    fontWeight: '800',
  },
  navHiddenCameraHost: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 1,
    height: 1,
    opacity: 0,
    overflow: 'hidden',
  },
  container: {
    flex: 1,
    backgroundColor: palette.background,
    paddingHorizontal: 14,
    paddingTop: 6,
    paddingBottom: 8,
  },
  topRow: {
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
    gap: 10,
  },
  statusContainer: {
    flex: 1,
    paddingVertical: 4,
  },
  settingsGearButton: {
    minWidth: 72,
    minHeight: 64,
    backgroundColor: palette.card,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: palette.gold,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  settingsGearIcon: {
    fontSize: 20,
    color: palette.gold,
  },
  settingsGearText: {
    color: palette.gold,
    fontSize: 12,
    fontWeight: '800',
    marginTop: 2,
  },
  statusText: {
    color: palette.gold,
    fontSize: 28,
    fontWeight: '800',
  },
  cameraWrapper: {
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: palette.gold,
    backgroundColor: palette.background,
    marginBottom: 10,
  },
  cameraArea: {
    flex: 1,
  },
  lastSpokenCard: {
    flex: 1,
    backgroundColor: palette.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: palette.gold,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 10,
    justifyContent: 'center',
  },
  lastSpokenCardExpanded: {
    paddingVertical: 18,
  },
  lastSpokenLabel: {
    color: palette.gold,
    fontSize: 13,
    fontWeight: '800',
    marginBottom: 6,
  },
  lastSpokenText: {
    color: palette.text,
    fontSize: 18,
    fontWeight: '700',
  },
  lastSpokenTextExpanded: {
    fontSize: 28,
    lineHeight: 36,
  },
  diagErrorBox: {
    marginBottom: 6,
    padding: 8,
    borderRadius: 8,
    backgroundColor: palette.card,
    borderWidth: 1,
    borderColor: palette.danger,
  },
  diagErrorText: {
    color: palette.text,
    fontSize: 12,
    fontFamily: 'monospace',
    textAlign: 'center',
  },
  bottomControls: {
    height: 296,
    justifyContent: 'space-between',
  },
  quickRow: {
    flexDirection: 'row',
    gap: 8,
    height: 74,
  },
  quickButton: {
    flex: 1,
    minHeight: 72,
    backgroundColor: palette.card,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: palette.gold,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  quickButtonText: {
    color: palette.text,
    fontSize: 15,
    fontWeight: '800',
    textAlign: 'center',
  },
  navQuickButton: {
    backgroundColor: palette.gold,
  },
  navQuickButtonText: {
    color: palette.background,
  },
  micArea: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingTop: 8,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(11, 22, 48, 0.92)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: palette.card,
    borderRadius: 16,
    borderWidth: 2,
    borderColor: palette.gold,
    padding: 20,
  },
  modalTitle: {
    color: palette.gold,
    fontSize: 24,
    fontWeight: '800',
    marginBottom: 12,
  },
  disclaimerText: {
    color: palette.text,
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 18,
  },
  settingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 20,
  },
  settingLabel: {
    color: palette.text,
    fontSize: 16,
    fontWeight: '700',
    flex: 1,
    marginRight: 12,
  },
  modalCloseButton: {
    minHeight: 72,
    backgroundColor: palette.gold,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 6,
  },
  modalCloseText: {
    color: palette.background,
    fontSize: 20,
    fontWeight: '800',
  },
  settingItemRow: {
    minHeight: 72,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: palette.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: palette.gold,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 10,
  },
  settingRowInfo: {
    flex: 1,
    marginRight: 10,
  },
  settingValue: {
    color: palette.gold,
    fontSize: 16,
    fontWeight: '800',
    marginTop: 2,
  },
  settingNote: {
    color: palette.secondaryText,
    fontSize: 13,
    marginTop: 4,
    lineHeight: 18,
  },
  stepperGroup: {
    flexDirection: 'row',
    gap: 8,
  },
  stepperBtn: {
    minWidth: 56,
    minHeight: 56,
    backgroundColor: palette.card,
    borderWidth: 2,
    borderColor: palette.gold,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  stepperBtnText: {
    color: palette.gold,
    fontSize: 24,
    fontWeight: '900',
  },
  settingContactCard: {
    minHeight: 72,
    backgroundColor: palette.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: palette.gold,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 10,
  },
  settingActionRow: {
    minHeight: 72,
    backgroundColor: palette.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: palette.gold,
    paddingHorizontal: 14,
    justifyContent: 'center',
    marginBottom: 10,
  },
  sectionLabel: {
    color: palette.gold,
    fontSize: 15,
    fontWeight: '800',
    marginTop: 8,
    marginBottom: 6,
  },
  settingBtnRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 12,
  },
  settingSmallBtn: {
    flex: 1,
    minHeight: 48,
    backgroundColor: palette.background,
    borderWidth: 1,
    borderColor: palette.gold,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 8,
  },
  settingDangerBtn: {
    flex: 1,
    minHeight: 48,
    backgroundColor: palette.danger,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 8,
  },
  settingSmallBtnText: {
    color: palette.text,
    fontSize: 14,
    fontWeight: '800',
  },
  inputField: {
    backgroundColor: palette.background,
    color: palette.text,
    borderWidth: 1,
    borderColor: palette.gold,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    marginBottom: 8,
  },
  sosOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(239, 68, 68, 0.94)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  sosOverlayTitle: {
    color: palette.text,
    fontSize: 44,
    fontWeight: '900',
    marginBottom: 12,
  },
  sosOverlaySub: {
    color: palette.text,
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
  },
});
