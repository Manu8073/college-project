import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  ObstacleOverlayState,
  subscribeObstacleOverlay,
} from '../modules/ObstacleModule';
import type { LaneId } from '../modules/obstacle/laneGuidance';

const OVERLAY_THROTTLE_MS = 333; // max 3 updates/sec

/**
 * Renders bounding boxes, high-contrast labels, and 3-lane walking guidance
 * over the active CameraHost preview.
 */
export const CameraOverlay: React.FC = React.memo(() => {
  const [overlay, setOverlay] = useState<ObstacleOverlayState | null>(null);
  const lastUpdateAtRef = useRef(0);

  useEffect(() => {
    return subscribeObstacleOverlay((next) => {
      if (next === null) {
        lastUpdateAtRef.current = 0;
        setOverlay(null);
        return;
      }
      const now = Date.now();
      if (now - lastUpdateAtRef.current >= OVERLAY_THROTTLE_MS) {
        lastUpdateAtRef.current = now;
        setOverlay(next);
      }
    });
  }, []);

  if (!overlay) return null;

  const { detections, frameWidth, frameHeight, laneResult } = overlay;
  const w = Math.max(1, frameWidth);
  const h = Math.max(1, frameHeight);
  const lanes: LaneId[] = ['left', 'centre', 'right'];

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {/* 3-lane guidance overlay in lower two-thirds (<=15% opacity, no red tint) */}
      {laneResult ? (
        <View style={styles.lanesRow}>
          {lanes.map((lane) => {
            const score = laneResult.scores[lane];
            const isSuggested = laneResult.suggestedLane === lane;
            const isBlocked = score >= 0.35;
            const bgColor = isBlocked
              ? 'rgba(255, 255, 255, 0.14)'
              : isSuggested
                ? 'rgba(90, 164, 250, 0.12)'
                : 'rgba(255, 255, 255, 0.04)';
            const borderColor = isBlocked
              ? 'rgba(255, 255, 255, 0.28)'
              : isSuggested
                ? 'rgba(142, 197, 255, 0.35)'
                : 'rgba(255, 255, 255, 0.12)';
            return (
              <View
                key={lane}
                style={[styles.laneBox, { backgroundColor: bgColor, borderColor }]}
              />
            );
          })}
        </View>
      ) : null}

      {/* Detection bounding boxes (thin 2 px white or light blue + small label chip) */}
      {detections.slice(0, 6).map((det, idx) => {
        const leftPct = Math.max(0, Math.min(95, (det.box.x1 / w) * 100));
        const topPct = Math.max(0, Math.min(95, (det.box.y1 / h) * 100));
        const widthPct = Math.max(5, Math.min(100 - leftPct, ((det.box.x2 - det.box.x1) / w) * 100));
        const heightPct = Math.max(5, Math.min(100 - topPct, ((det.box.y2 - det.box.y1) / h) * 100));
        const boxColor = det.group === 'hazard' ? '#8EC5FF' : '#FFFFFF';
        const capName =
          det.friendlyName.charAt(0).toUpperCase() + det.friendlyName.slice(1);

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
                borderColor: boxColor,
              },
            ]}
          >
            <View style={styles.detLabelAnchor}>
              <View style={[styles.detLabelBg, { backgroundColor: boxColor }]}>
                <Text style={styles.detLabelText}>
                  {capName}, {det.distance}
                </Text>
              </View>
            </View>
          </View>
        );
      })}
    </View>
  );
});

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
    borderWidth: 2,
    borderRadius: 6,
    overflow: 'visible',
  },
  detLabelAnchor: {
    position: 'absolute',
    top: 0,
    left: 0,
    minWidth: 220,
    alignItems: 'flex-start',
  },
  detLabelBg: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderBottomRightRadius: 6,
    borderTopLeftRadius: 4,
  },
  detLabelText: {
    color: '#0B1220',
    fontSize: 16,
    fontWeight: '700',
  },
});
