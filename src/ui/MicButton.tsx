import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { VoiceState } from '../core/VoiceController';
import { theme } from './theme';

interface MicButtonProps {
  voiceState: VoiceState;
  onPress: () => void;
  stateLabel?: string;
}

const STATE_LABELS: Record<VoiceState, string> = {
  IDLE: 'Tap to Speak',
  LISTENING: 'Listening...',
  PROCESSING: 'Thinking...',
  SPEAKING: 'Speaking...',
};

const ACCESSIBILITY_LABELS: Record<VoiceState, string> = {
  IDLE: 'Start listening',
  LISTENING: 'Cancel listening',
  PROCESSING: 'Processing command, tap to cancel',
  SPEAKING: 'Speaking reply, tap to stop',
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
        onPress={onPress}
        accessible={true}
        accessibilityRole="button"
        accessibilityLabel={ACCESSIBILITY_LABELS[voiceState]}
        accessibilityHint="Double tap to activate voice assistant"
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
    width: 220,
    height: 220,
    borderRadius: 110,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 4,
  },
  buttonIdle: {
    backgroundColor: '#1E1E1E',
    borderColor: theme.colors.primary,
  },
  buttonListening: {
    backgroundColor: theme.colors.primary,
    borderColor: '#FFFFFF',
  },
  buttonProcessing: {
    backgroundColor: '#0A2540',
    borderColor: '#0A84FF',
  },
  buttonSpeaking: {
    backgroundColor: '#2C1E00',
    borderColor: '#FF9F0A',
  },
  micIcon: {
    fontSize: 56,
    marginBottom: 8,
  },
  buttonText: {
    fontSize: 20,
    fontWeight: '700',
    color: theme.colors.textPrimary,
  },
  buttonTextDark: {
    color: '#000000',
  },
  stateText: {
    marginTop: 20,
    fontSize: 18,
    fontWeight: '600',
    color: theme.colors.primary,
  },
});
