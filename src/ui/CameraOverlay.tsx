import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  ObstacleOverlayState,
  subscribeObstacleOverlay,
} from '../modules/ObstacleModule';
import type { LaneArrow, LaneId } from '../modules/obstacle/laneGuidance';

const ARROW_SYMBOL: Record<LaneArrow, string> = {
  left: '← LEFT',
  up: '↑ CLEAR',
  right: '→ RIGHT',
  stop: '■ STOP',
};

/**
 * Renders bounding boxes, high-contrast labels, and 3-lane walking guidance
 * over the active CameraHost preview.
 */
export const CameraOverlay: React.FC = () => {
  const [overlay, setOverlay] = useState<ObstacleOverlayState | null>(null);

  useEffect(() => {
    return subscribeObstacleOverlay(setOverlay);
  }, []);

  if (!overlay) return null;

  const { detections, frameWidth, frameHeight, laneResult } = overlay;
  const w = Math.max(1, frameWidth);
  const h = Math.max(1, frameHeight);
  const lanes: LaneId[] = ['left', 'centre', 'right'];

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {/* 3-lane guidance overlay in lower two-thirds */}
      {laneResult ? (
        <View style={styles.lanesRow}>
          {lanes.map((lane) => {
            const score = laneResult.scores[lane];
            const isSuggested = laneResult.suggestedLane === lane;
            const isBlocked = score >= 0.35;
            const bgColor = isBlocked
              ? 'rgba(255, 59, 48, 0.25)'
              : isSuggested
                ? 'rgba(52, 199, 89, 0.22)'
                : 'rgba(255, 255, 255, 0.04)';
            const borderColor = isBlocked
              ? '#FF3B30'
              : isSuggested
                ? '#34C759'
                : 'rgba(255, 255, 255, 0.2)';
            return (
              <View
                key={lane}
                style={[styles.laneBox, { backgroundColor: bgColor, borderColor }]}
              />
            );
          })}
        </View>
      ) : null}

      {/* Detection bounding boxes */}
      {detections.slice(0, 6).map((det, idx) => {
        const leftPct = Math.max(0, Math.min(95, (det.box.x1 / w) * 100));
        const topPct = Math.max(0, Math.min(95, (det.box.y1 / h) * 100));
        const widthPct = Math.max(5, Math.min(100 - leftPct, ((det.box.x2 - det.box.x1) / w) * 100));
        const heightPct = Math.max(5, Math.min(100 - topPct, ((det.box.y2 - det.box.y1) / h) * 100));
        const color = det.group === 'hazard' ? '#FF3B30' : '#FFD400';

        return (
          <View
            key={`${det.classId}-${idx}`}
            style={[
              styles.detBox,
              {
                left: `${leftPct}%`,
                top: `${topPct}%`,
                width: `${widthPct}%`,
                height: `${heightPct}%`,
                borderColor: color,
              },
            ]}
          >
            <View style={[styles.detLabelBg, { backgroundColor: color }]}>
              <Text style={styles.detLabelText} numberOfLines={1}>
                {det.friendlyName} ({det.distance})
              </Text>
            </View>
          </View>
        );
      })}

      {/* Large direction arrow badge */}
      {laneResult ? (
        <View
          style={[
            styles.arrowBadge,
            laneResult.isStop ? styles.arrowStop : styles.arrowGo,
          ]}
        >
          <Text style={styles.arrowText}>{ARROW_SYMBOL[laneResult.arrow]}</Text>
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  lanesRow: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '33%',
    bottom: 0,
    flexDirection: 'row',
  },
  laneBox: {
    flex: 1,
    borderWidth: 1,
  },
  detBox: {
    position: 'absolute',
    borderWidth: 3,
    borderRadius: 4,
  },
  detLabelBg: {
    alignSelf: 'flex-start',
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  detLabelText: {
    color: '#000000',
    fontSize: 16,
    fontWeight: '800',
  },
  arrowBadge: {
    position: 'absolute',
    bottom: 4,
    left: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#FFFFFF',
  },
  arrowGo: {
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
  },
  arrowStop: {
    backgroundColor: '#CC0000',
  },
  arrowText: {
    color: '#FFD400',
    fontSize: 10,
    fontWeight: '800',
  },
});
