/**
 * Clean monochrome line icons built with React Native Views (zero SVG/font deps).
 */

import React from 'react';
import { StyleSheet, View } from 'react-native';

interface IconProps {
  color: string;
}

/** Detect: viewfinder scan corners + center dot */
export const DetectIcon: React.FC<IconProps> = ({ color }) => (
  <View style={s.box} accessibilityElementsHidden>
    <View style={[s.corner, s.tl, { borderColor: color }]} />
    <View style={[s.corner, s.tr, { borderColor: color }]} />
    <View style={[s.corner, s.bl, { borderColor: color }]} />
    <View style={[s.corner, s.br, { borderColor: color }]} />
    <View style={[s.detectDot, { backgroundColor: color }]} />
  </View>
);

/** Read: open book / page with lines */
export const ReadIcon: React.FC<IconProps> = ({ color }) => (
  <View style={[s.bookOuter, { borderColor: color }]} accessibilityElementsHidden>
    <View style={[s.bookLine, { backgroundColor: color, width: 12 }]} />
    <View style={[s.bookLine, { backgroundColor: color, width: 12 }]} />
    <View style={[s.bookLine, { backgroundColor: color, width: 8 }]} />
  </View>
);

/** Currency: banknote rectangle with center circle */
export const CurrencyIcon: React.FC<IconProps> = ({ color }) => (
  <View style={[s.banknoteOuter, { borderColor: color }]} accessibilityElementsHidden>
    <View style={[s.banknoteInner, { borderColor: color }]} />
  </View>
);

/** Navigate: directional arrow pointing upper-right */
export const NavigateIcon: React.FC<IconProps> = ({ color }) => (
  <View style={s.box} accessibilityElementsHidden>
    <View style={s.navArrowWrap}>
      <View style={[s.navArrowHead, { borderColor: color }]} />
      <View style={[s.navArrowTail, { backgroundColor: color }]} />
    </View>
  </View>
);

/** Settings: gear ring with teeth + center dot */
export const SettingsIcon: React.FC<IconProps> = ({ color }) => (
  <View style={s.box} accessibilityElementsHidden>
    <View style={[s.gearRing, { borderColor: color }]}>
      <View style={[s.gearDot, { backgroundColor: color }]} />
    </View>
    <View style={[s.gearToothV, { top: 1, backgroundColor: color }]} />
    <View style={[s.gearToothV, { bottom: 1, backgroundColor: color }]} />
    <View style={[s.gearToothH, { left: 1, backgroundColor: color }]} />
    <View style={[s.gearToothH, { right: 1, backgroundColor: color }]} />
  </View>
);

const s = StyleSheet.create({
  box: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Detect
  corner: {
    position: 'absolute',
    width: 7,
    height: 7,
    borderWidth: 2,
  },
  tl: { top: 2, left: 2, borderRightWidth: 0, borderBottomWidth: 0, borderTopLeftRadius: 2 },
  tr: { top: 2, right: 2, borderLeftWidth: 0, borderBottomWidth: 0, borderTopRightRadius: 2 },
  bl: { bottom: 2, left: 2, borderRightWidth: 0, borderTopWidth: 0, borderBottomLeftRadius: 2 },
  br: { bottom: 2, right: 2, borderLeftWidth: 0, borderTopWidth: 0, borderBottomRightRadius: 2 },
  detectDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  // Read
  bookOuter: {
    width: 20,
    height: 22,
    borderWidth: 2,
    borderRadius: 3,
    paddingHorizontal: 2,
    paddingVertical: 4,
    justifyContent: 'space-between',
  },
  bookLine: {
    height: 2,
    borderRadius: 1,
  },
  // Currency
  banknoteOuter: {
    width: 24,
    height: 16,
    borderRadius: 3,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  banknoteInner: {
    width: 7,
    height: 7,
    borderRadius: 4,
    borderWidth: 2,
  },
  // Navigate
  navArrowWrap: {
    width: 18,
    height: 18,
    alignItems: 'center',
    justifyContent: 'center',
    transform: [{ rotate: '45deg' }],
  },
  navArrowHead: {
    width: 11,
    height: 11,
    borderTopWidth: 2.5,
    borderRightWidth: 2.5,
    transform: [{ rotate: '-45deg' }],
    marginBottom: -4,
  },
  navArrowTail: {
    width: 2.5,
    height: 11,
    borderRadius: 1.5,
  },
  // Settings
  gearRing: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 2.2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gearDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
  },
  gearToothV: {
    position: 'absolute',
    width: 3,
    height: 4,
    borderRadius: 1,
  },
  gearToothH: {
    position: 'absolute',
    width: 4,
    height: 3,
    borderRadius: 1,
  },
});
