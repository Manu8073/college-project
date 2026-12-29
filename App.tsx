import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Dimensions,
  Modal,
  NativeModules,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  TurboModuleRegistry,
  useColorScheme,
  Vibration,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { HomeScreen } from './src/screens/HomeScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { resolveTheme, type ThemeKey } from './src/ui/theme';
import { CameraCardHud, type ActiveCameraFeature } from './src/ui/CameraCardHud';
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
  saveAppSettings,
  setListenWhileSpeaking,
  setNavCameraEnabled,
  setReduceMotion,
  setSosContact,
  setTheme,
  setVibrationSetting,
  setWakeWordEnabled,
  setWakeWordSensitivity,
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
  const [, setStatusText] = useState('NETRA Ready');
  const [lastSpoken, setLastSpoken] = useState(SAFETY_DISCLAIMER);
  const [themeKey, setThemeKey] = useState<ThemeKey>(() => loadAppSettings().theme);
  const [reduceMotion, setReduceMotionState] = useState(() => loadAppSettings().reduceMotion);
  const colorScheme = useColorScheme();
  const activeTheme = resolveTheme(themeKey, colorScheme === 'dark');
  const [diagError, setDiagError] = useState<string | null>(null);
  const [hasCameraPermission, setHasCameraPermission] = useState(false);
  const [navSession, setNavSession] = useState<NavSessionState>({
    active: false,
    destinationQuery: null,
  });
  const [navObstacleMode, setNavObstacleMode] = useState(() => loadAppSettings().navCameraEnabled);
  const [navStreaming, setNavStreaming] = useState(false);
  const [homeStreaming, setHomeStreaming] = useState(cameraService.isStreaming());
  const [homeCapturingPhoto, setHomeCapturingPhoto] = useState(false);
  const [homeCameraPreOpen, setHomeCameraPreOpen] = useState(false);
  const [activeCameraFeature, setActiveCameraFeature] = useState<ActiveCameraFeature | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showDevMonitor] = useState(false);
  const [sosSecondsLeft, setSosSecondsLeft] = useState<number | null>(null);
  const [appSettingsState, setAppSettingsState] = useState(() => loadAppSettings());
  const [cautionVisible, setCautionVisible] = useState(
    () => !loadAppSettings().firstRunDisclaimerShown
  );
  const [wakeEngineStatus, setWakeEngineStatus] = useState<'active' | 'disabled'>('disabled');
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
            case 'online_questions_on': {
              const s = saveAppSettings({ onlineQuestionsEnabled: true, onlineQuestionsConsentShown: true });
              setAppSettingsState(s);
              return [{ text: 'Online questions are on.', priority: 'NORMAL', lang: 'en-IN' }];
            }
            case 'online_questions_off': {
              const s = saveAppSettings({ onlineQuestionsEnabled: false });
              setAppSettingsState(s);
              return [{ text: 'Online questions are off.', priority: 'NORMAL', lang: 'en-IN' }];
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
    console.log('[REL] FEATURE_START name=navigation');
    closeSettings();
    setNavSession({ active: true, destinationQuery });
  }, [closeSettings]);

  const handleNavigationEnd = useCallback((result: NavigationCompletionResult) => {
    console.log(`[NAV] CLOSE reason=${result.reason} message="${result.message ?? ''}"`);
    console.log(`[REL] FEATURE_OK name=navigation reason=${result.reason}`);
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
    console.log('[REL] APP_START');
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
          !getAppSettings().firstRunDisclaimerShown &&
          /\b(i understand|understand|agree|accept)\b/i.test(t)
        ) {
          const updated = markFirstRunDisclaimerShown();
          setAppSettingsState(updated);
          setCautionVisible(false);
          return;
        }
        if (
          sosControllerRef.current?.isCountingDown() &&
          /\b(stop|cancel|abort|no)\b/i.test(t)
        ) {
          sosControllerRef.current.cancel('voice_stop');
          return;
        }
        if (/\b(detect|find|read|padho|odu|currency|money|note|rupee)\b/i.test(t)) {
          homeCamReasonRef.current = t.trim().slice(0, 24);
          setActiveCameraFeature(
            /\b(read|padho|odu)\b/i.test(t)
              ? 'read'
              : /\b(currency|money|note|rupee)\b/i.test(t)
                ? 'currency'
                : 'detect'
          );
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
      setActiveCameraFeature(
        /\bread\b/i.test(transcript)
          ? 'read'
          : /\bcurrency\b/i.test(transcript)
            ? 'currency'
            : 'detect'
      );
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
    (timeoutMs?: number, skipBeep?: boolean, options?: { suppressWakeRestart?: boolean; cueMode?: 'beep' | 'nav' | 'none' }) =>
      controllerRef.current!.listenOnce(timeoutMs, skipBeep, options),
    []
  );
  const navListenCandidates = useCallback(
    (timeoutMs?: number, skipBeep?: boolean, options?: { suppressWakeRestart?: boolean; cueMode?: 'beep' | 'nav' | 'none' }) =>
      controllerRef.current!.listenCandidates(timeoutMs, skipBeep, options),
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
  const navGetLastListenMeta = useCallback(
    () => controllerRef.current!.getLastNavListenMeta(),
    []
  );
  const navResumeWakeAfterFlow = useCallback(
    () => controllerRef.current!.resumeWakeAfterNavFlow(),
    []
  );
  const navSetPendingQuestion = useCallback(
    (kind: 'confirm' | 'choice', onAnswer: (transcript: string) => void, onCancel?: () => void) =>
      controllerRef.current!.setPendingNavQuestion(kind, onAnswer, onCancel),
    []
  );
  const navClearPendingQuestion = useCallback(
    (reason: string) => controllerRef.current!.clearPendingNavQuestion(reason),
    []
  );
  const navListenForPendingQuestion = useCallback(
    (kind: 'confirm' | 'choice', timeoutMs: number) =>
      controllerRef.current!.listenForPendingNavQuestion(kind, timeoutMs),
    []
  );
  const navHasPendingQuestion = useCallback(
    () => controllerRef.current!.hasPendingNavQuestion(),
    []
  );
  const navMicButtonPress = useCallback(
    () => controllerRef.current!.handleMicButtonPress(),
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

  const winHeight = Dimensions.get('window').height;
  const navCamW = 110;
  const navCamH = 150;
  const homeCamTop = (StatusBar.currentHeight ?? 28) + 12;
  const homeCamH = Math.round(winHeight * 0.42);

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
      setActiveCameraFeature(null);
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
            getLastNavListenMeta={navGetLastListenMeta}
            resumeWakeAfterNavFlow={navResumeWakeAfterFlow}
            setPendingNavQuestion={navSetPendingQuestion}
            clearPendingNavQuestion={navClearPendingQuestion}
            listenForPendingNavQuestion={navListenForPendingQuestion}
            hasPendingNavQuestion={navHasPendingQuestion}
            onMicButtonPress={navMicButtonPress}
            onStartObstacleScan={navStartObstacleScan}
            onStopObstacleScan={navStopObstacleScan}
            onReadTextDuringNav={navReadTextDuringNav}
            renderCameraSlot={navRenderCameraSlot}
            onNavigationEnd={handleNavigationEnd}
            theme={activeTheme}
            reduceMotion={reduceMotion}
            vibrationEnabled={appSettingsState.vibrationEnabled}
          />
        </NavigationErrorBoundary>
      ) : (
        <SafeAreaView style={[styles.container, { backgroundColor: activeTheme.background }]}>
          <StatusBar barStyle={activeTheme.key === 'light' ? 'dark-content' : 'light-content'} />

          {__DEV__ && showDevMonitor && diagError ? (
            <View style={styles.diagErrorBox}>
              <Text style={styles.diagErrorText}>{diagError}</Text>
            </View>
          ) : null}

          {__DEV__ && showDevMonitor ? <DevOverlay currentState={voiceState} events={events} /> : null}

          <HomeScreen
            theme={activeTheme}
            reduceMotion={reduceMotion}
            cameraActive={homeCameraExpanded}
            activeCameraFeature={activeCameraFeature}
            cameraCardHeight={homeCamH}
            lastSpoken={lastSpoken}
            voiceState={voiceState}
            vibrationEnabled={appSettingsState.vibrationEnabled}
            onMicPress={handleMicPress}
            onReplay={() => {
              controllerRef.current?.speakDirect(lastSpoken, 'NORMAL');
            }}
            onSos={() => {
              sosControllerRef.current?.startCountdown();
            }}
            onDetect={() => triggerCommand('detect objects')}
            onRead={() => triggerCommand('read text')}
            onCurrency={() => triggerCommand('check currency')}
            onNavigate={() => {
              if (appSettingsState.vibrationEnabled) {
                Vibration.vibrate(30);
              }
              openNavigation(null);
            }}
            onSettings={() => {
              if (appSettingsState.vibrationEnabled) {
                Vibration.vibrate(30);
              }
              openSettings('button');
            }}
          />

          <Modal
            visible={settingsOpen}
            animationType={reduceMotion ? 'none' : 'slide'}
            onRequestClose={closeSettings}
          >
            <SettingsScreen
              theme={activeTheme}
              themeKey={themeKey}
              reduceMotion={reduceMotion}
              settings={appSettingsState}
              navCameraEnabled={navObstacleMode}
              wakeEngineStatus={wakeEngineStatus}
              onClose={closeSettings}
              onSpeechSlower={() => {
                const s = adjustSpeechRate('slower');
                setAppSettingsState(s);
                controllerRef.current?.speakDirect('Speech slower.', 'NORMAL');
              }}
              onSpeechFaster={() => {
                const s = adjustSpeechRate('faster');
                setAppSettingsState(s);
                controllerRef.current?.speakDirect('Speech faster.', 'NORMAL');
              }}
              onVolumeDown={() => {
                const s = adjustSpeechVolume('softer');
                setAppSettingsState(s);
                controllerRef.current?.setSpeechVolume(s.speechVolume);
                controllerRef.current?.speakDirect('Speech softer.', 'NORMAL');
              }}
              onVolumeUp={() => {
                const s = adjustSpeechVolume('louder');
                setAppSettingsState(s);
                controllerRef.current?.setSpeechVolume(s.speechVolume);
                controllerRef.current?.speakDirect('Speech louder.', 'NORMAL');
              }}
              onToggleVibration={(v) => {
                const next = setVibrationSetting(v);
                setAppSettingsState(next);
                controllerRef.current?.speakDirect(
                  v ? 'Vibration started.' : 'Vibration stopped.',
                  'NORMAL'
                );
              }}
              onToggleWakeWord={(v) => {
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
              onChangeWakeSensitivity={(lvl) => {
                const next = setWakeWordSensitivity(lvl);
                setAppSettingsState(next);
                controllerRef.current?.speakDirect(`Sensitivity ${lvl}.`, 'NORMAL');
              }}
              onToggleListenWhileSpeaking={(v) => {
                const next = setListenWhileSpeaking(v);
                setAppSettingsState(next);
                controllerRef.current?.speakDirect(
                  v ? 'Listen while speaking on.' : 'Listen while speaking off.',
                  'NORMAL'
                );
              }}
              onToggleOnlineQuestions={(v) => {
                const next = saveAppSettings({
                  onlineQuestionsEnabled: v,
                  onlineQuestionsConsentShown: true,
                });
                setAppSettingsState(next);
                controllerRef.current?.speakDirect(
                  v ? 'Online questions are on.' : 'Online questions are off.',
                  'NORMAL'
                );
              }}
              onToggleNavCamera={(value) => {
                setNavObstacleMode(value);
                setNavCameraEnabled(value);
              }}
              onSelectTheme={(key) => {
                setThemeKey(key);
                const next = setTheme(key);
                setAppSettingsState(next);
              }}
              onToggleReduceMotion={(v) => {
                setReduceMotionState(v);
                const next = setReduceMotion(v);
                setAppSettingsState(next);
              }}
              onSetContactByVoice={() => {
                closeSettings();
                void runSetEmergencyContactVoice();
              }}
              onSaveContact={(name, phone) => {
                const digits = phone.replace(/[^\d+]/g, '');
                if (digits.length < 7) {
                  controllerRef.current?.speakDirect('Enter a valid phone number.', 'HIGH');
                  return;
                }
                const next = setSosContact({
                  name: name.trim() || 'Emergency Contact',
                  phone: digits,
                });
                setAppSettingsState(next);
                controllerRef.current?.speakDirect('Emergency contact saved.', 'NORMAL');
              }}
              onClearContact={() => {
                const next = setSosContact(null);
                setAppSettingsState(next);
              }}
              onTestSosCountdown={() => {
                closeSettings();
                sosControllerRef.current?.startCountdown();
              }}
              onTabDetect={() => {
                closeSettings();
                triggerCommand('detect objects');
              }}
              onTabRead={() => {
                closeSettings();
                triggerCommand('read text');
              }}
              onTabCurrency={() => {
                closeSettings();
                triggerCommand('check currency');
              }}
              onTabNavigate={() => {
                closeSettings();
                openNavigation(null);
              }}
            />
          </Modal>
        </SafeAreaView>
      )}

      {/* Single CameraHost mounted once for both Home (when active) and Navigation */}
      <View
        pointerEvents="none"
        style={
          navSession.active
            ? navStreaming
              ? [styles.navFloatingCameraHost, { top: (StatusBar.currentHeight ?? 28) + 78, width: navCamW, height: navCamH }]
              : styles.navHiddenCameraHost
            : homeCameraExpanded
              ? [styles.homeFloatingCameraHost, { top: homeCamTop, height: homeCamH }]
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

      {homeCameraExpanded && !navSession.active ? (
        <CameraCardHud
          theme={activeTheme}
          feature={activeCameraFeature ?? 'detect'}
          top={homeCamTop}
          height={homeCamH}
          lastSpoken={lastSpoken}
          reduceMotion={reduceMotion}
          vibrationEnabled={appSettingsState.vibrationEnabled}
          onStop={() => {
            if (homeStreaming) {
              handleMicPress();
            } else {
              setHomeCameraPreOpen(false);
              void controllerRef.current?.runTranscript('stop', 'en-IN');
            }
          }}
          onReplay={() => {
            controllerRef.current?.speakDirect(lastSpoken, 'NORMAL');
          }}
        />
      ) : null}

      {/* First-run caution (shown once until accepted) */}
      <Modal
        visible={cautionVisible}
        transparent={false}
        animationType={reduceMotion ? 'none' : 'fade'}
      >
        <SafeAreaView style={[styles.cautionRoot, { backgroundColor: activeTheme.background }]}>
          <View style={styles.cautionBody}>
            <View
              style={[
                styles.cautionIconCircle,
                {
                  backgroundColor: activeTheme.surfaceHigh,
                  borderColor: activeTheme.useBorderElevation ? activeTheme.borderElevation : 'transparent',
                  borderWidth: activeTheme.useBorderElevation ? 2 : 0,
                },
              ]}
              accessibilityElementsHidden
            >
              <Text style={[styles.cautionIconText, { color: activeTheme.primary }]}>!</Text>
            </View>
            <Text
              style={[styles.cautionTitle, { color: activeTheme.onSurface }]}
              accessibilityRole="header"
            >
              Before you start
            </Text>
            <Text style={[styles.cautionText, { color: activeTheme.onSurfaceVariant }]}>
              {SAFETY_DISCLAIMER}
            </Text>
          </View>
          <View style={styles.cautionFooter}>
            <TouchableOpacity
              style={[
                styles.cautionBtn,
                { backgroundColor: activeTheme.primary },
              ]}
              onPress={() => {
                if (appSettingsState.vibrationEnabled) Vibration.vibrate(30);
                const updated = markFirstRunDisclaimerShown();
                setAppSettingsState(updated);
                setCautionVisible(false);
              }}
              accessibilityRole="button"
              accessibilityLabel="I understand"
            >
              <Text style={[styles.cautionBtnText, { color: activeTheme.onPrimary }]}>
                I understand
              </Text>
            </TouchableOpacity>
            <Text style={[styles.cautionHint, { color: activeTheme.onSurfaceVariant }]}>
              Or say: I understand
            </Text>
          </View>
        </SafeAreaView>
      </Modal>

      {/* Full-screen red-tinted overlay during 5s SOS countdown */}
      {sosSecondsLeft !== null ? (
        <Pressable
          style={styles.sosOverlay}
          onPress={() => {
            Vibration.vibrate(40);
            sosControllerRef.current?.cancel('screen_tap');
          }}
          accessibilityRole="button"
          accessibilityLabel={`Sending an emergency alert in ${sosSecondsLeft} seconds. Press anywhere to cancel`}
        >
          <View style={styles.sosCenter}>
            <Text style={styles.sosBigNumber}>{sosSecondsLeft}</Text>
            <Text style={styles.sosOverlaySub}>
              Sending an emergency alert in {sosSecondsLeft}{' '}
              {sosSecondsLeft === 1 ? 'second' : 'seconds'}
            </Text>
          </View>
          <TouchableOpacity
            style={styles.sosCancelBtn}
            onPress={() => {
              Vibration.vibrate(40);
              sosControllerRef.current?.cancel('screen_tap');
            }}
            accessibilityRole="button"
            accessibilityLabel="Cancel emergency alert"
          >
            <Text style={styles.sosCancelText}>Cancel</Text>
          </TouchableOpacity>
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
    left: 20,
    right: 20,
    borderRadius: 32,
    overflow: 'hidden',
    backgroundColor: '#0F172A',
  },
  navFloatingCameraHost: {
    position: 'absolute',
    right: 16,
    borderRadius: 20,
    overflow: 'hidden',
    borderWidth: 2.5,
    borderColor: '#1F8A3D',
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
  },
  cameraArea: {
    flex: 1,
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
  cautionRoot: {
    flex: 1,
    paddingHorizontal: 24,
    paddingVertical: 28,
    justifyContent: 'space-between',
  },
  cautionBody: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  cautionIconCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 24,
  },
  cautionIconText: {
    fontSize: 38,
    fontWeight: '800',
  },
  cautionTitle: {
    fontSize: 34,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 16,
  },
  cautionText: {
    fontSize: 22,
    fontWeight: '500',
    textAlign: 'center',
    lineHeight: 32,
  },
  cautionFooter: {
    alignItems: 'center',
    gap: 12,
  },
  cautionBtn: {
    width: '100%',
    minHeight: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cautionBtnText: {
    fontSize: 20,
    fontWeight: '700',
  },
  cautionHint: {
    fontSize: 17,
    fontWeight: '500',
  },
  sosOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 50,
    backgroundColor: 'rgba(185, 28, 28, 0.96)',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingVertical: 48,
  },
  sosCenter: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  sosBigNumber: {
    color: '#FFFFFF',
    fontSize: 96,
    fontWeight: '900',
    lineHeight: 108,
    marginBottom: 16,
  },
  sosOverlaySub: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
    lineHeight: 30,
  },
  sosCancelBtn: {
    width: '100%',
    minHeight: 72,
    borderRadius: 36,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sosCancelText: {
    color: '#B91C1C',
    fontSize: 22,
    fontWeight: '800',
  },
});
