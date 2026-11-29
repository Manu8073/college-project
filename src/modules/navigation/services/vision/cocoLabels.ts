/**
 * Pedestrian-relevant COCO class labels (0-indexed) supported by EfficientDet-Lite0.
 * Classes not listed here (e.g. indoor kitchen utensils) are ignored during outdoor navigation.
 */
export const OBSTACLE_COCO_LABELS: Record<number, string> = {
  0: 'person',
  1: 'bicycle',
  2: 'car',
  3: 'motorcycle',
  5: 'bus',
  7: 'truck',
  9: 'traffic light',
  10: 'fire hydrant',
  11: 'stop sign',
  13: 'bench',
  15: 'cat',
  16: 'dog',
  17: 'horse',
  19: 'cow',
  56: 'chair',
  58: 'potted plant',
};

export function getObstacleLabel(classId: number): string | null {
  return OBSTACLE_COCO_LABELS[Math.round(classId)] ?? null;
}

