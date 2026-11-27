import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { VCEvent, VoiceState } from '../core/VoiceController';

interface DevOverlayProps {
  currentState: VoiceState;
  events: VCEvent[];
}

const STATE_COLORS: Record<VoiceState, string> = {
  IDLE: '#34C759',
  LISTENING: '#FFD600',
  PROCESSING: '#0A84FF',
  SPEAKING: '#FF9F0A',
};

/**
 * Dev-only overlay displaying current VoiceController state and last 10 [VC] events.
 * Hidden from accessibility tree so TalkBack focuses on the primary controls.
 */
export const DevOverlay: React.FC<DevOverlayProps> = ({ currentState, events }) => {
  if (!__DEV__) {
    return null;
  }

  return (
    <View
      style={styles.container}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden={true}
    >
      <View style={styles.headerRow}>
        <Text style={styles.headerTitle}>DEV MONITOR</Text>
        <View style={styles.stateBadge}>
          <View
            style={[styles.dot, { backgroundColor: STATE_COLORS[currentState] }]}
          />
          <Text style={[styles.stateText, { color: STATE_COLORS[currentState] }]}>
            {currentState}
          </Text>
        </View>
      </View>

      <ScrollView style={styles.logList} nestedScrollEnabled={true}>
        {events.length === 0 ? (
          <Text style={styles.emptyText}>No [VC] events yet</Text>
        ) : (
          events.map((ev) => (
            <Text key={ev.id} style={styles.logLine} numberOfLines={1}>
              <Text style={styles.timestamp}>{ev.timestamp} </Text>
              <Text style={styles.message}>{ev.message}</Text>
            </Text>
          ))
        )}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    backgroundColor: 'rgba(20, 20, 24, 0.92)',
    borderColor: '#33333A',
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginTop: 10,
    maxHeight: 175,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#2A2A30',
    paddingBottom: 4,
  },
  headerTitle: {
    fontSize: 11,
    fontWeight: '700',
    color: '#8E8E93',
    letterSpacing: 1,
  },
  stateBadge: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginRight: 6,
  },
  stateText: {
    fontSize: 12,
    fontWeight: '800',
  },
  logList: {
    maxHeight: 130,
  },
  emptyText: {
    fontSize: 11,
    color: '#636366',
  },
  logLine: {
    fontSize: 11,
    fontFamily: 'monospace',
    lineHeight: 15,
  },
  timestamp: {
    color: '#8E8E93',
  },
  message: {
    color: '#E5E5EA',
  },
});
