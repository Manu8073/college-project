/**
 * MicOrb - Reusable animated voice orb for Home and Navigation.
 * Uses only transform and opacity with useNativeDriver: true.
 * Respects reduceMotion and uses a lighter mode when cameraActive is true.
 */

import React, { useEffect, useRef } from 'react';
import {
  Animated,
  StyleSheet,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import type { VoiceState } from '../core/VoiceController';
import type { NetraTheme } from './theme/tokens';

export interface MicOrbProps {
  theme: NetraTheme;
  voiceState: VoiceState;
  reduceMotion: boolean;
  cameraActive: boolean;
  vibrationEnabled: boolean;
  onPress: () => void;
  size?: number;
}

function MicGlyph({ color }: { color: string }) {
  return (
    <View style={g.micWrap} accessibilityElementsHidden>
      <View style={[g.micHead, { backgroundColor: color }]} />
      <View style={[g.micCup, { borderColor: color }]} />
      <View style={[g.micStem, { backgroundColor: color }]} />
      <View style={[g.micBase, { backgroundColor: color }]} />
    </View>
  );
}

function SpeakerWaveGlyph({
  color,
  bar1,
  bar2,
  bar3,
}: {
  color: string;
  bar1: Animated.Value;
  bar2: Animated.Value;
  bar3: Animated.Value;
}) {
  return (
    <View style={g.spkRow} accessibilityElementsHidden>
      <View style={g.spkIcon}>
        <View style={[g.spkBox, { backgroundColor: color }]} />
        <View style={[g.spkCone, { borderRightColor: color }]} />
      </View>
      <View style={g.spkBars}>
        <Animated.View
          style={[g.spkBar, { height: 14, backgroundColor: color, transform: [{ scaleY: bar1 }] }]}
        />
        <Animated.View
          style={[g.spkBar, { height: 24, backgroundColor: color, transform: [{ scaleY: bar2 }] }]}
        />
        <Animated.View
          style={[g.spkBar, { height: 18, backgroundColor: color, transform: [{ scaleY: bar3 }] }]}
        />
      </View>
    </View>
  );
}

export const MicOrb: React.FC<MicOrbProps> = React.memo(({
  theme,
  voiceState,
  reduceMotion: reduceMotionProp,
  cameraActive,
  vibrationEnabled,
  onPress,
  size = 196,
}) => {
  const reduceMotion = reduceMotionProp || cameraActive;
  const coreSize = Math.round(size * 0.74);
  const isListening = voiceState === 'LISTENING';
  const isProcessing = voiceState === 'PROCESSING';
  const isSpeaking = voiceState === 'SPEAKING';
  const isIdle = voiceState === 'IDLE';

  // 200 ms crossfade when voiceState changes
  const iconFade = useRef(new Animated.Value(1)).current;
  const prevStateRef = useRef<VoiceState>(voiceState);
  useEffect(() => {
    if (prevStateRef.current !== voiceState) {
      prevStateRef.current = voiceState;
      if (reduceMotion) {
        iconFade.setValue(1);
      } else {
        iconFade.setValue(0.15);
        Animated.timing(iconFade, {
          toValue: 1,
          duration: 200,
          useNativeDriver: true,
        }).start();
      }
    }
  }, [voiceState, reduceMotion, iconFade]);

  // Idle glow (disabled when cameraActive or reduceMotion)
  const glowAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    let loop: Animated.CompositeAnimation | null = null;
    if (isIdle && !cameraActive && !reduceMotion) {
      loop = Animated.loop(
        Animated.sequence([
          Animated.timing(glowAnim, { toValue: 1, duration: 2200, useNativeDriver: true }),
          Animated.timing(glowAnim, { toValue: 0, duration: 2200, useNativeDriver: true }),
        ])
      );
      loop.start();
    } else {
      glowAnim.setValue(0);
    }
    return () => {
      loop?.stop();
    };
  }, [isIdle, cameraActive, reduceMotion, glowAnim]);

  // Listening: 3 expanding ripple rings + small waveform bars (or 1 pulse ring in lighter camera mode)
  const ring1 = useRef(new Animated.Value(0)).current;
  const ring2 = useRef(new Animated.Value(0)).current;
  const ring3 = useRef(new Animated.Value(0)).current;
  const wave1 = useRef(new Animated.Value(0.6)).current;
  const wave2 = useRef(new Animated.Value(1)).current;
  const wave3 = useRef(new Animated.Value(0.7)).current;

  useEffect(() => {
    const loops: Animated.CompositeAnimation[] = [];
    if (isListening && !reduceMotion) {
      const startRing = (val: Animated.Value, delay: number) => {
        val.setValue(0);
        const l = Animated.loop(
          Animated.sequence([
            Animated.delay(delay),
            Animated.timing(val, { toValue: 1, duration: 1400, useNativeDriver: true }),
          ])
        );
        loops.push(l);
        l.start();
      };
      startRing(ring1, 0);
      if (!cameraActive) {
        startRing(ring2, 450);
        startRing(ring3, 900);
        const startBar = (val: Animated.Value, dur: number) => {
          const l = Animated.loop(
            Animated.sequence([
              Animated.timing(val, { toValue: 1.25, duration: dur, useNativeDriver: true }),
              Animated.timing(val, { toValue: 0.45, duration: dur, useNativeDriver: true }),
            ])
          );
          loops.push(l);
          l.start();
        };
        startBar(wave1, 280);
        startBar(wave2, 340);
        startBar(wave3, 240);
      }
    } else {
      ring1.setValue(0);
      ring2.setValue(0);
      ring3.setValue(0);
      wave1.setValue(0.7);
      wave2.setValue(1);
      wave3.setValue(0.7);
    }
    return () => {
      loops.forEach((l) => l.stop());
    };
  }, [isListening, cameraActive, reduceMotion, ring1, ring2, ring3, wave1, wave2, wave3]);

  // Processing: 3 bouncing dots
  const dot1 = useRef(new Animated.Value(0)).current;
  const dot2 = useRef(new Animated.Value(0)).current;
  const dot3 = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loops: Animated.CompositeAnimation[] = [];
    if (isProcessing && !reduceMotion && !cameraActive) {
      const bounce = (val: Animated.Value, delay: number) => {
        const l = Animated.loop(
          Animated.sequence([
            Animated.delay(delay),
            Animated.timing(val, { toValue: -10, duration: 260, useNativeDriver: true }),
            Animated.timing(val, { toValue: 0, duration: 260, useNativeDriver: true }),
            Animated.delay(300),
          ])
        );
        loops.push(l);
        l.start();
      };
      bounce(dot1, 0);
      bounce(dot2, 160);
      bounce(dot3, 320);
    } else {
      dot1.setValue(0);
      dot2.setValue(0);
      dot3.setValue(0);
    }
    return () => {
      loops.forEach((l) => l.stop());
    };
  }, [isProcessing, cameraActive, reduceMotion, dot1, dot2, dot3]);

  // Speaking: moving sound bars + gentle pulse ring
  const spkRing = useRef(new Animated.Value(0)).current;
  const spk1 = useRef(new Animated.Value(0.6)).current;
  const spk2 = useRef(new Animated.Value(1)).current;
  const spk3 = useRef(new Animated.Value(0.7)).current;
  useEffect(() => {
    const loops: Animated.CompositeAnimation[] = [];
    if (isSpeaking && !reduceMotion) {
      const rLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(spkRing, { toValue: 1, duration: 900, useNativeDriver: true }),
          Animated.timing(spkRing, { toValue: 0, duration: 900, useNativeDriver: true }),
        ])
      );
      loops.push(rLoop);
      rLoop.start();
      if (!cameraActive) {
        const barLoop = (val: Animated.Value, dur: number) => {
          const l = Animated.loop(
            Animated.sequence([
              Animated.timing(val, { toValue: 1.3, duration: dur, useNativeDriver: true }),
              Animated.timing(val, { toValue: 0.45, duration: dur, useNativeDriver: true }),
            ])
          );
          loops.push(l);
          l.start();
        };
        barLoop(spk1, 250);
        barLoop(spk2, 310);
        barLoop(spk3, 210);
      }
    } else {
      spkRing.setValue(0);
      spk1.setValue(0.7);
      spk2.setValue(1);
      spk3.setValue(0.8);
    }
    return () => {
      loops.forEach((l) => l.stop());
    };
  }, [isSpeaking, cameraActive, reduceMotion, spkRing, spk1, spk2, spk3]);

  const glowOpacity = cameraActive
    ? 0
    : reduceMotion
      ? 0.24
      : glowAnim.interpolate({ inputRange: [0, 1], outputRange: [0.16, 0.42] });

  const iconColor = theme.key === 'hc' ? '#000000' : '#FFFFFF';

  const orbA11yLabel = cameraActive
    ? 'Stop scanning'
    : isIdle
      ? 'Start listening'
      : isListening
        ? 'Listening. Press to cancel'
        : isProcessing
          ? 'Processing command, press to cancel'
          : 'Speaking reply, press to stop';

  const renderRing = (anim: Animated.Value, key: string) => (
    <Animated.View
      key={key}
      pointerEvents="none"
      style={{
        position: 'absolute',
        width: coreSize,
        height: coreSize,
        borderRadius: coreSize / 2,
        borderWidth: 2,
        borderColor: theme.primary,
        opacity: anim.interpolate({ inputRange: [0, 1], outputRange: [0.65, 0] }),
        transform: [
          { scale: anim.interpolate({ inputRange: [0, 1], outputRange: [1, 1.42] }) },
        ],
      }}
    />
  );

  return (
    <View style={[s.container, { width: size, height: size }]}>
      {/* Idle soft glow */}
      {!cameraActive ? (
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: theme.orbGlow,
            opacity: glowOpacity,
          }}
        />
      ) : null}

      {/* Listening ripple rings */}
      {isListening && !reduceMotion ? (
        <>
          {renderRing(ring1, 'r1')}
          {!cameraActive ? renderRing(ring2, 'r2') : null}
          {!cameraActive ? renderRing(ring3, 'r3') : null}
        </>
      ) : null}

      {/* Speaking / camera-active gentle pulse ring */}
      {(isSpeaking || (cameraActive && isProcessing)) && !reduceMotion ? (
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            width: coreSize + 18,
            height: coreSize + 18,
            borderRadius: (coreSize + 18) / 2,
            borderWidth: 2.5,
            borderColor: theme.primary,
            opacity: spkRing.interpolate({ inputRange: [0, 1], outputRange: [0.3, 0.75] }),
            transform: [
              { scale: spkRing.interpolate({ inputRange: [0, 1], outputRange: [0.98, 1.08] }) },
            ],
          }}
        />
      ) : null}

      {/* Frosted outer ring */}
      <View
        pointerEvents="none"
        style={[
          s.outerRing,
          {
            width: size - 18,
            height: size - 18,
            borderRadius: (size - 18) / 2,
            borderColor: theme.useBorderElevation
              ? theme.borderElevation
              : isListening
                ? theme.primary
                : 'rgba(255,255,255,0.65)',
            borderWidth: isListening ? 2.5 : 1.5,
            backgroundColor: theme.useBorderElevation
              ? 'transparent'
              : 'rgba(255,255,255,0.18)',
          },
        ]}
      />

      {/* Core touch target (no flat highlight ellipse) */}
      <TouchableOpacity
        style={[
          s.core,
          {
            width: coreSize,
            height: coreSize,
            borderRadius: coreSize / 2,
            backgroundColor: isListening
              ? theme.primaryContainer
              : isSpeaking
                ? theme.orbGradEnd
                : theme.orbGradMid,
            shadowColor: cameraActive ? 'transparent' : theme.orbGlow,
            elevation: cameraActive ? 4 : 10,
          },
        ]}
        onPress={() => {
          if (vibrationEnabled) Vibration.vibrate(35);
          onPress();
        }}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel={orbA11yLabel}
        accessibilityHint="Double press to activate voice assistant"
        accessibilityState={{
          busy: isProcessing,
          selected: isListening,
        }}
      >
        <Animated.View style={{ opacity: iconFade, alignItems: 'center' }}>
          {isProcessing ? (
            <View style={g.dotsRow} accessibilityElementsHidden>
              <Animated.View
                style={[g.dot, { backgroundColor: iconColor, transform: [{ translateY: dot1 }] }]}
              />
              <Animated.View
                style={[g.dot, { backgroundColor: iconColor, transform: [{ translateY: dot2 }] }]}
              />
              <Animated.View
                style={[g.dot, { backgroundColor: iconColor, transform: [{ translateY: dot3 }] }]}
              />
            </View>
          ) : isSpeaking ? (
            <SpeakerWaveGlyph color={iconColor} bar1={spk1} bar2={spk2} bar3={spk3} />
          ) : isListening && !cameraActive ? (
            <View style={g.listenWrap} accessibilityElementsHidden>
              <MicGlyph color={iconColor} />
              <View style={g.listenBars}>
                <Animated.View
                  style={[g.listenBar, { backgroundColor: iconColor, transform: [{ scaleY: wave1 }] }]}
                />
                <Animated.View
                  style={[g.listenBar, { backgroundColor: iconColor, transform: [{ scaleY: wave2 }] }]}
                />
                <Animated.View
                  style={[g.listenBar, { backgroundColor: iconColor, transform: [{ scaleY: wave3 }] }]}
                />
              </View>
            </View>
          ) : (
            <MicGlyph color={iconColor} />
          )}
        </Animated.View>
      </TouchableOpacity>
    </View>
  );
});

const g = StyleSheet.create({
  micWrap: { alignItems: 'center', justifyContent: 'center' },
  micHead: { width: 18, height: 28, borderRadius: 9 },
  micCup: {
    width: 30,
    height: 16,
    borderWidth: 3.2,
    borderTopWidth: 0,
    borderBottomLeftRadius: 15,
    borderBottomRightRadius: 15,
    marginTop: -10,
  },
  micStem: { width: 3.2, height: 7 },
  micBase: { width: 16, height: 3.2, borderRadius: 2 },
  listenWrap: { alignItems: 'center', gap: 6 },
  listenBars: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 14 },
  listenBar: { width: 4, height: 12, borderRadius: 2 },
  dotsRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  spkRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  spkIcon: { flexDirection: 'row', alignItems: 'center' },
  spkBox: { width: 10, height: 16, borderRadius: 2 },
  spkCone: {
    width: 0,
    height: 0,
    borderTopWidth: 12,
    borderBottomWidth: 12,
    borderRightWidth: 13,
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
    marginLeft: -1,
  },
  spkBars: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  spkBar: { width: 4.5, borderRadius: 2.5 },
});

const s = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  outerRing: {
    position: 'absolute',
  },
  core: {
    alignItems: 'center',
    justifyContent: 'center',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.9,
    shadowRadius: 20,
  },
});
