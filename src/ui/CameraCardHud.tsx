/**
 * CameraCardHud - Stitch-faithful overlay rendered above the active CameraHost card.
 * Includes:
 *  - White corner brackets
 *  - Top-center "Scanning" status chip
 *  - Top-right red "Stop" pill (minHeight 56)
 *  - Optional native-driver scan line (disabled when reduceMotion=true)
 *  - Overlapping bottom white result card (speaker icon, label, result text, replay)
 */

import React from 'react';
import {
  StyleSheet,
  Text,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import type { NetraTheme } from './theme/tokens';
import { R } from './theme/spacing';

export type ActiveCameraFeature = 'detect' | 'read' | 'currency';

export interface CameraCardHudProps {
  theme: NetraTheme;
  feature: ActiveCameraFeature;
  top: number;
  height: number;
  lastSpoken: string;
  reduceMotion: boolean;
  vibrationEnabled: boolean;
  onStop: () => void;
  onReplay: () => void;
}

const FEATURE_LABEL: Record<ActiveCameraFeature, string> = {
  detect: 'GUIDANCE',
  read: 'TEXT',
  currency: 'CURRENCY',
};

function SpeakerGlyph({ color }: { color: string }) {
  return (
    <View style={s.speakerWrap} accessibilityElementsHidden>
      <View style={[s.speakerBox, { backgroundColor: color }]} />
      <View style={[s.speakerCone, { borderRightColor: color }]} />
      <View style={[s.speakerWave, { borderColor: color }]} />
    </View>
  );
}

export const CameraCardHud: React.FC<CameraCardHudProps> = React.memo(({
  theme,
  feature,
  top,
  height,
  lastSpoken,
  reduceMotion: _reduceMotion,
  vibrationEnabled,
  onStop,
  onReplay,
}) => {

  return (
    <View
      pointerEvents="box-none"
      style={[
        s.container,
        {
          top,
          height,
          borderRadius: 32,
          borderWidth: theme.useBorderElevation ? 2 : 0,
          borderColor: theme.borderElevation,
        },
      ]}
    >
      {/* White corner brackets (above result card) */}
      <View pointerEvents="none" style={[s.bracket, s.bTL]} />
      <View pointerEvents="none" style={[s.bracket, s.bTR]} />
      <View pointerEvents="none" style={[s.bracket, s.bBL]} />
      <View pointerEvents="none" style={[s.bracket, s.bBR]} />

      {/* Top-center Scanning chip */}
      <View pointerEvents="none" style={s.topRow}>
        <View style={s.scanningChip} accessible={true} accessibilityLabel="Scanning">
          <View style={s.scanningDot} />
          <Text style={s.scanningText}>Scanning</Text>
        </View>
      </View>

      {/* Top-right Red Stop pill (placed below top-right corner bracket so bracket stays visible) */}
      <TouchableOpacity
        style={s.stopPill}
        onPress={() => {
          if (vibrationEnabled) Vibration.vibrate(40);
          onStop();
        }}
        accessibilityRole="button"
        accessibilityLabel="Stop"
        activeOpacity={0.85}
      >
        <Text style={s.stopText}>Stop</Text>
      </TouchableOpacity>

      {/* Scan line paused while camera is active to avoid UI thread overhead */}

      {/* Overlapping white result card at bottom of camera card */}
      <View
        style={[
          s.resultCard,
          {
            backgroundColor: theme.surface,
            borderColor: theme.useBorderElevation ? theme.borderElevation : theme.outlineVariant,
            borderWidth: theme.useBorderElevation ? 2 : 1,
          },
        ]}
        accessible={true}
        accessibilityRole="text"
        accessibilityLabel={`${FEATURE_LABEL[feature]}: ${lastSpoken}`}
        accessibilityLiveRegion="polite"
      >
        <View style={[s.speakerCircle, { backgroundColor: theme.surfaceHigh }]} accessibilityElementsHidden>
          <SpeakerGlyph color={theme.primary} />
        </View>
        <View style={s.resultTextCol}>
          <Text style={[s.featureLabel, { color: theme.primary }]} numberOfLines={1}>
            {FEATURE_LABEL[feature]}
          </Text>
          <Text
            style={[
              s.resultText,
              { color: theme.onSurface },
              feature === 'detect' && s.resultTextDetect,
            ]}
            numberOfLines={2}
            ellipsizeMode="tail"
          >
            {lastSpoken}
          </Text>
        </View>
        <TouchableOpacity
          style={s.replayBtn}
          onPress={() => {
            if (vibrationEnabled) Vibration.vibrate(25);
            onReplay();
          }}
          accessibilityRole="button"
          accessibilityLabel="Replay last spoken sentence"
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <Text style={[s.replayGlyph, { color: theme.onSurfaceVariant }]} accessibilityElementsHidden>
            {'↻'}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
});

const s = StyleSheet.create({
  container: {
    position: 'absolute',
    left: 20,
    right: 20,
    zIndex: 4,
    overflow: 'hidden',
  },
  bracket: {
    position: 'absolute',
    width: 24,
    height: 24,
    borderColor: '#FFFFFF',
    borderWidth: 2.5,
  },
  bTL: { top: 18, left: 18, borderRightWidth: 0, borderBottomWidth: 0, borderTopLeftRadius: 8 },
  bTR: { top: 18, right: 18, borderLeftWidth: 0, borderBottomWidth: 0, borderTopRightRadius: 8 },
  bBL: { bottom: 132, left: 18, borderRightWidth: 0, borderTopWidth: 0, borderBottomLeftRadius: 8 },
  bBR: { bottom: 132, right: 18, borderLeftWidth: 0, borderTopWidth: 0, borderBottomRightRadius: 8 },
  topRow: {
    marginTop: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanningChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    borderRadius: R.full,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
  },
  scanningDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#3B8FF3',
    marginRight: 6,
  },
  scanningText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
  },
  stopPill: {
    position: 'absolute',
    top: 48,
    right: 18,
    minHeight: 56,
    paddingHorizontal: 20,
    borderRadius: R.full,
    backgroundColor: '#D32F2F',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 5,
  },
  stopText: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
  },
  scanLine: {
    position: 'absolute',
    top: 76,
    left: 28,
    right: 28,
    height: 2,
    backgroundColor: '#5AA4FA',
    opacity: 0.85,
  },
  resultCard: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 12,
    borderRadius: 24,
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    shadowColor: '#0B1220',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.14,
    shadowRadius: 12,
    elevation: 6,
  },
  speakerCircle: {
    width: 48,
    height: 48,
    borderRadius: R.full,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  resultTextCol: {
    flex: 1,
    paddingHorizontal: 12,
  },
  featureLabel: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  resultText: {
    fontSize: 22,
    fontWeight: '700',
    marginTop: 2,
  },
  resultTextDetect: {
    fontSize: 24,
    fontWeight: '700',
  },
  replayBtn: {
    width: 48,
    height: 48,
    borderRadius: R.full,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  replayGlyph: {
    fontSize: 24,
    fontWeight: '700',
  },
  speakerWrap: {
    width: 24,
    height: 24,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  speakerBox: {
    width: 6,
    height: 10,
    borderRadius: 1,
  },
  speakerCone: {
    width: 0,
    height: 0,
    borderTopWidth: 7,
    borderBottomWidth: 7,
    borderRightWidth: 8,
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
    marginLeft: -1,
  },
  speakerWave: {
    width: 6,
    height: 12,
    borderRightWidth: 2,
    borderTopRightRadius: 6,
    borderBottomRightRadius: 6,
    marginLeft: 2,
  },
});
