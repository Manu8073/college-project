export interface BoundingBoxNormalized {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export interface DetectedObstacle {
  classId: number;
  label: string;
  confidence: number;
  box: BoundingBoxNormalized;
}

export interface ObstacleAlert {
  label: string;
  spokenWarning: string;
  timestamp: number;
}

