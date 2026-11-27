import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View, StatusBar } from 'react-native';
import { MicButton } from './src/ui/MicButton';
import { DevOverlay } from './src/ui/DevOverlay';
import { theme } from './src/ui/theme';
import { ModuleRegistry } from './src/core/ModuleRegistry';
import { VCEvent, VoiceController, VoiceState } from './src/core/VoiceController';
import { CameraHost, cameraService } from './src/core/CameraService';
import { ReadTextModule } from './src/modules/ReadTextModule';
import { CurrencyModule } from './src/modules/CurrencyModule';
import { ObstacleModule, warmupObstacleDetector } from './src/modules/ObstacleModule';
import { EchoModule } from './src/modules/echo';

export default function App() {
  const [voiceState, setVoiceState] = useState<VoiceState>('IDLE');
  const [events, setEvents] = useState<VCEvent[]>([]);
  const [statusText, setStatusText] = useState('NETRA Ready');
  const [diagError, setDiagError] = useState<string | null>(null);
  const [hasCameraPermission, setHasCameraPermission] = useState(false);

  const controllerRef = useRef<VoiceController | null>(null);

  if (!controllerRef.current) {
    const registry = new ModuleRegistry();
    registry.register(ReadTextModule);
    registry.register(CurrencyModule);
    registry.register(ObstacleModule);
    registry.register(EchoModule);
    controllerRef.current = new VoiceController(registry);
  }

  useEffect(() => {
    void cameraService.ensurePermission().then((granted) => {
      setHasCameraPermission(granted);
    });
    void warmupObstacleDetector().catch(() => {
      // Non-fatal: ObstacleModule will retry and speak error if needed when invoked
    });
  }, []);

  useEffect(() => {
    const vc = controllerRef.current!;
    const unsubscribe = vc.subscribe({
      onStateChange: (state) => {
        setVoiceState(state);
        switch (state) {
          case 'IDLE':
            setStatusText('NETRA Ready');
            break;
          case 'LISTENING':
            setDiagError(null);
            setStatusText('Listening (max 6s)...');
            break;
          case 'PROCESSING':
            setStatusText('Processing...');
            break;
          case 'SPEAKING':
            setStatusText('Speaking...');
            break;
        }
      },
      onTranscript: (t) => {
        setStatusText(`Heard: "${t}"`);
      },
      onSpeech: (text) => {
        setStatusText(text);
      },
      onDiagnosticError: (detail) => {
        setDiagError(detail);
      },
      onEventsChange: (evts) => {
        setEvents(evts);
      },
    });

    return () => {
      unsubscribe();
      vc.destroy();
    };
  }, []);

  const handleMicPress = () => {
    void controllerRef.current?.handleMicButtonPress();
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" />
      <CameraHost hasPermission={hasCameraPermission} />

      <View
        style={styles.header}
        accessible={true}
        accessibilityRole="header"
        accessibilityLabel="NETRA Assistive App"
      >
        <Text style={styles.title}>NETRA</Text>
        <Text style={styles.subtitle}>Vision & Voice Assistant</Text>
      </View>

      <DevOverlay currentState={voiceState} events={events} />

      {__DEV__ && diagError ? (
        <View style={styles.diagErrorBox}>
          <Text style={styles.diagErrorText}>{diagError}</Text>
        </View>
      ) : null}

      <View style={styles.micArea}>
        <MicButton
          voiceState={voiceState}
          onPress={handleMicPress}
          stateLabel={statusText}
        />
      </View>

      <View style={styles.footer}>
        <Text
          style={styles.footerText}
          accessible={true}
          accessibilityLabel="Accessible layout: Giant central button for voice commands"
        >
          Push-to-talk • Tap center to speak
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
    justifyContent: 'space-between',
    paddingVertical: 44,
    paddingHorizontal: 20,
  },
  header: {
    alignItems: 'center',
    marginTop: 6,
  },
  title: {
    ...theme.typography.title,
    color: theme.colors.primary,
    letterSpacing: 2,
  },
  subtitle: {
    ...theme.typography.subtitle,
    marginTop: 4,
  },
  diagErrorBox: {
    marginTop: 8,
    padding: 8,
    borderRadius: 8,
    backgroundColor: '#3A1111',
    borderWidth: 1,
    borderColor: '#FF453A',
  },
  diagErrorText: {
    color: '#FF9B95',
    fontSize: 12,
    fontFamily: 'monospace',
    textAlign: 'center',
  },
  micArea: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  footer: {
    alignItems: 'center',
    marginBottom: 10,
  },
  footerText: {
    fontSize: 14,
    color: theme.colors.textSecondary,
    textAlign: 'center',
  },
});
