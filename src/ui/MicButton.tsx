import React from 'react';
import { StyleSheet, Text, TouchableOpacity, Vibration, View } from 'react-native';
import { VoiceState } from '../core/VoiceController';
import { palette } from './colors';

interface MicButtonProps {
  voiceState: VoiceState;
  onPress: () => void;
  stateLabel?: string;
}

const STATE_LABELS: Record<VoiceState, string> = {
  IDLE: 'Press to speak',
  LISTENING: 'Listening...',
  PROCESSING: 'Thinking...',
  SPEAKING: 'Speaking...',
};

const ACCESSIBILITY_LABELS: Record<VoiceState, string> = {
  IDLE: 'Start listening',
  LISTENING: 'Cancel listening',
  PROCESSING: 'Processing command, press to cancel',
  SPEAKING: 'Speaking reply, press to stop',
};

/**
 * Giant Mic Button designed for blind and visually impaired users.
 * High-contrast, minimum 160x160 touch target, TalkBack-ready.
 */
export const MicButton: React.FC<MicButtonProps> = ({
  voiceState,
  onPress,
  stateLabel,
}) => {
  const isListening = voiceState === 'LISTENING';
  const isSpeaking = voiceState === 'SPEAKING';
  const isProcessing = voiceState === 'PROCESSING';

  return (
    <View style={styles.container}>
      <TouchableOpacity
        style={[
          styles.button,
          isListening && styles.buttonListening,
          isSpeaking && styles.buttonSpeaking,
          isProcessing && styles.buttonProcessing,
          voiceState === 'IDLE' && styles.buttonIdle,
        ]}
        onPress={() => {
          Vibration.vibrate(35);
          onPress();
        }}
        accessible={true}
        accessibilityRole="button"
        accessibilityLabel={ACCESSIBILITY_LABELS[voiceState]}
        accessibilityHint="Double press to activate voice assistant"
        accessibilityState={{ busy: isProcessing, selected: isListening }}
        activeOpacity={0.8}
      >
        <Text style={styles.micIcon}>
          {isSpeaking ? '🔊' : isProcessing ? '⏳' : '🎙️'}
        </Text>
        <Text
          style={[
            styles.buttonText,
            isListening && styles.buttonTextDark,
          ]}
        >
          {STATE_LABELS[voiceState]}
        </Text>
      </TouchableOpacity>
      <Text
        style={styles.stateText}
        accessible={true}
        accessibilityRole="text"
        accessibilityLiveRegion="polite"
      >
        {stateLabel ?? STATE_LABELS[voiceState]}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  button: {
    width: 176,
    height: 176,
    borderRadius: 88,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 4,
    shadowColor: palette.gold,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.45,
    shadowRadius: 16,
    elevation: 10,
  },
  buttonIdle: {
    backgroundColor: palette.card,
    borderColor: palette.gold,
  },
  buttonListening: {
    backgroundColor: palette.gold,
    borderColor: palette.text,
  },
  buttonProcessing: {
    backgroundColor: palette.card,
    borderColor: palette.success,
  },
  buttonSpeaking: {
    backgroundColor: palette.card,
    borderColor: palette.gold,
  },
  micIcon: {
    fontSize: 44,
    marginBottom: 6,
  },
  buttonText: {
    fontSize: 20,
    fontWeight: '800',
    color: palette.text,
  },
  buttonTextDark: {
    color: palette.background,
  },
  stateText: {
    marginTop: 10,
    fontSize: 16,
    fontWeight: '700',
    color: palette.gold,
  },
});
