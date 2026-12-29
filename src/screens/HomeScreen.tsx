/**
 * HomeScreen - Stitch-faithful voice-first Home & Camera-active layout.
 * Idle Home (top to bottom):
 *   1. Time-of-day greeting (36 bold) + subtitle
 *   2. Last-spoken card (speaker icon | last spoken sentence | replay icon)
 *   3. MicOrb (196 wide, animated Idle/Listening/Processing/Speaking states)
 *   4. Emergency SOS pill (72 high, full width minus 20 margins)
 *   5. Floating pill tab bar (Detect | Read | Currency | Navigate | Settings)
 *
 * Camera active (Detect / Read / Currency):
 *   - Greeting & SOS pill hidden; top spacer reserves space for CameraHost + CameraCardHud
 *   - MicOrb sits fully below the camera card in lighter mode (glow OFF)
 *   - Active feature tab highlighted in soft blue rounded pill
 */

import React, { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  StyleSheet,
  Text,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import type { VoiceState } from '../core/VoiceController';
import type { ActiveCameraFeature } from '../ui/CameraCardHud';
import { MicOrb } from '../ui/MicOrb';
import {
  CurrencyIcon,
  DetectIcon,
  NavigateIcon,
  ReadIcon,
  SettingsIcon,
} from '../ui/TabIcons';
import type { NetraTheme } from '../ui/theme/tokens';
import { R, S, T } from '../ui/theme/spacing';

export interface HomeScreenProps {
  theme: NetraTheme;
  reduceMotion: boolean;
  cameraActive: boolean;
  activeCameraFeature: ActiveCameraFeature | null;
  cameraCardHeight: number;
  lastSpoken: string;
  voiceState: VoiceState;
  vibrationEnabled: boolean;
  onMicPress: () => void;
  onReplay: () => void;
  onSos: () => void;
  onDetect: () => void;
  onRead: () => void;
  onCurrency: () => void;
  onNavigate: () => void;
  onSettings: () => void;
}

function getGreeting(): string {
  const h = new Date().getHours();
  if (h < 5) return 'Good night';
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  if (h < 21) return 'Good evening';
  return 'Good night';
}

function SpeakerIcon({ color }: { color: string }) {
  return (
    <View style={iconStyles.speakerWrap} accessibilityElementsHidden>
      <View style={[iconStyles.speakerBox, { backgroundColor: color }]} />
      <View style={[iconStyles.speakerCone, { borderRightColor: color }]} />
      <View style={[iconStyles.speakerWave, { borderColor: color }]} />
    </View>
  );
}

function useSystemReduceMotion(): boolean {
  const [sysReduce, setSysReduce] = useState(false);

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (mounted) setSysReduce(Boolean(enabled));
      })
      .catch(() => {});

    const sub = AccessibilityInfo.addEventListener?.(
      'reduceMotionChanged',
      (enabled) => {
        if (mounted) setSysReduce(Boolean(enabled));
      }
    );
    return () => {
      mounted = false;
      sub?.remove?.();
    };
  }, []);

  return sysReduce;
}

export const HomeScreen: React.FC<HomeScreenProps> = React.memo(({
  theme,
  reduceMotion,
  cameraActive,
  activeCameraFeature,
  cameraCardHeight,
  lastSpoken,
  voiceState,
  vibrationEnabled,
  onMicPress,
  onReplay,
  onSos,
  onDetect,
  onRead,
  onCurrency,
  onNavigate,
  onSettings,
}) => {
  const systemReduceMotion = useSystemReduceMotion();
  const effectiveReduceMotion = reduceMotion || systemReduceMotion;

  useEffect(() => {
    console.log(`[REL] SCREEN_SHOWN home theme=${theme.key}`);
  }, [theme.key]);

  const s = makeStyles(theme);

  const tabs: Array<{
    key: string;
    label: string;
    a11y: string;
    onPress: () => void;
    renderIcon: (color: string) => React.ReactNode;
  }> = [
    {
      key: 'detect',
      label: 'Detect',
      a11y: 'Detect objects',
      onPress: onDetect,
      renderIcon: (c) => <DetectIcon color={c} />,
    },
    {
      key: 'read',
      label: 'Read',
      a11y: 'Read text',
      onPress: onRead,
      renderIcon: (c) => <ReadIcon color={c} />,
    },
    {
      key: 'currency',
      label: 'Currency',
      a11y: 'Check currency',
      onPress: onCurrency,
      renderIcon: (c) => <CurrencyIcon color={c} />,
    },
    {
      key: 'navigate',
      label: 'Navigate',
      a11y: 'Navigate',
      onPress: onNavigate,
      renderIcon: (c) => <NavigateIcon color={c} />,
    },
    {
      key: 'settings',
      label: 'Settings',
      a11y: 'Settings',
      onPress: onSettings,
      renderIcon: (c) => <SettingsIcon color={c} />,
    },
  ];

  return (
    <View style={s.root}>
      {cameraActive ? (
        <View style={{ height: cameraCardHeight + 12, width: '100%' }} />
      ) : (
        <>
          {/* 1. Greeting */}
          <View style={s.headerSection}>
            <Text style={s.greeting} accessibilityRole="header">
              {getGreeting()}
            </Text>
            <Text style={s.subtitle}>Say a command or press the mic</Text>
          </View>

          {/* 2. Last-spoken card (above orb) */}
          <View
            style={s.lastCard}
            accessible={true}
            accessibilityRole="text"
            accessibilityLabel={`Last spoken: ${lastSpoken}`}
            accessibilityLiveRegion="polite"
          >
            <View style={s.speakerBtn} accessibilityElementsHidden>
              <SpeakerIcon color={theme.primary} />
            </View>
            <Text style={s.lastText} numberOfLines={3} ellipsizeMode="tail">
              {lastSpoken}
            </Text>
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
              <Text
                style={[s.replayGlyph, { color: theme.onSurfaceVariant }]}
                accessibilityElementsHidden
              >
                {'↻'}
              </Text>
            </TouchableOpacity>
          </View>
        </>
      )}

      {/* 3. Mic orb (>= 190 wide) */}
      <MicOrb
        theme={theme}
        voiceState={voiceState}
        reduceMotion={effectiveReduceMotion}
        cameraActive={cameraActive}
        vibrationEnabled={vibrationEnabled}
        onPress={onMicPress}
        size={196}
      />

      {/* 4. Emergency SOS pill (hidden while a camera feature is active) */}
      {!cameraActive ? (
        <TouchableOpacity
          style={s.sosPill}
          onPress={() => {
            if (vibrationEnabled) Vibration.vibrate(40);
            onSos();
          }}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel="Emergency SOS"
        >
          <Text style={s.sosTitle}>Emergency SOS</Text>
          <Text style={s.sosSub}>Press or say emergency</Text>
        </TouchableOpacity>
      ) : null}

      {/* 5. Floating pill tab bar (5 items, no Voice tab) */}
      <View style={s.tabBar} accessibilityRole="tablist">
        {tabs.map((tab) => {
          const isSelected = cameraActive && activeCameraFeature === tab.key;
          const iconColor = isSelected ? theme.tabActive : theme.tabInactive;
          return (
            <TouchableOpacity
              key={tab.key}
              style={s.tabItem}
              onPress={tab.onPress}
              accessibilityRole="button"
              accessibilityLabel={tab.a11y}
              accessibilityState={{ selected: isSelected }}
            >
              <View
                style={[
                  s.tabIconWrap,
                  isSelected && {
                    backgroundColor: theme.surfaceHigh,
                    borderRadius: 14,
                    paddingHorizontal: 10,
                  },
                ]}
              >
                {tab.renderIcon(iconColor)}
              </View>
              <Text
                style={[
                  s.tabLabel,
                  { color: iconColor },
                  isSelected && s.tabLabelSelected,
                ]}
                numberOfLines={1}
              >
                {tab.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
});

const iconStyles = StyleSheet.create({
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

function makeStyles(t: NetraTheme) {
  const cardShadow = t.useBorderElevation
    ? {}
    : {
        shadowColor: t.shadowColor,
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.08,
        shadowRadius: 16,
        elevation: 4,
      };
  const tabShadow = t.useBorderElevation
    ? {}
    : {
        shadowColor: t.shadowColor,
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.12,
        shadowRadius: 18,
        elevation: 8,
      };

  return StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: t.background,
      paddingHorizontal: 12,
      paddingBottom: S.sm,
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    headerSection: {
      alignItems: 'center',
      paddingTop: S.sm,
    },
    greeting: {
      ...T.greeting,
      color: t.onSurface,
      textAlign: 'center',
    },
    subtitle: {
      ...T.subtitle,
      color: t.onSurfaceVariant,
      marginTop: 4,
      textAlign: 'center',
    },
    lastCard: {
      width: '100%',
      minHeight: 96,
      marginHorizontal: 8,
      backgroundColor: t.surface,
      borderRadius: R.card,
      paddingHorizontal: S.md,
      paddingVertical: S.sm,
      flexDirection: 'row',
      alignItems: 'center',
      ...cardShadow,
      borderWidth: t.useBorderElevation ? 2 : 1,
      borderColor: t.useBorderElevation ? t.borderElevation : t.outlineVariant,
    },
    speakerBtn: {
      width: 48,
      height: 48,
      borderRadius: R.full,
      backgroundColor: t.surfaceHigh,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    lastText: {
      flex: 1,
      ...T.bodyXL,
      color: t.onSurface,
      paddingHorizontal: S.sm,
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
      fontSize: 26,
      fontWeight: '700',
    },
    sosPill: {
      alignSelf: 'stretch',
      marginHorizontal: 8,
      height: 72,
      borderRadius: 36,
      backgroundColor: '#D32F2F',
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: t.key === 'hc' ? 3 : 0,
      borderColor: t.key === 'hc' ? '#FFFFFF' : 'transparent',
      shadowColor: '#D32F2F',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: t.useBorderElevation ? 0 : 0.25,
      shadowRadius: 10,
      elevation: t.useBorderElevation ? 0 : 4,
    },
    sosTitle: {
      color: '#FFFFFF',
      fontSize: 19,
      fontWeight: '700',
      lineHeight: 24,
    },
    sosSub: {
      color: '#FFFFFF',
      fontSize: 16,
      fontWeight: '400',
      lineHeight: 20,
      opacity: 0.92,
    },
    tabBar: {
      width: '100%',
      minHeight: 80,
      backgroundColor: t.tabBackground,
      borderRadius: R.full,
      paddingHorizontal: 10,
      paddingVertical: 6,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      ...tabShadow,
      borderWidth: t.useBorderElevation ? 2 : 1,
      borderColor: t.useBorderElevation ? t.borderElevation : t.outlineVariant,
      marginBottom: 4,
    },
    tabItem: {
      minHeight: 64,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tabIconWrap: {
      height: 28,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tabLabel: {
      fontSize: 16,
      fontWeight: '600',
      lineHeight: 20,
      marginTop: 2,
      textAlign: 'center',
    },
    tabLabelSelected: {
      fontWeight: '700',
    },
  });
}
