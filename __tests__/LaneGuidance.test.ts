import {
  computeLaneScores,
  LaneGuidanceTracker,
} from '../src/modules/obstacle/laneGuidance';
import type { ObstacleDetection } from '../src/modules/obstacle/obstacleUtils';

const FRAME_W = 300;
const FRAME_H = 300;

function makeDet(
  label: string,
  cxNorm: number,
  topNorm: number,
  bottomNorm: number,
  widthNorm = 0.25,
  distance: ObstacleDetection['distance'] = 'close',
  group: ObstacleDetection['group'] = 'hazard'
): ObstacleDetection {
  const halfW = widthNorm / 2;
  const x1 = Math.max(0, cxNorm - halfW) * FRAME_W;
  const x2 = Math.min(1, cxNorm + halfW) * FRAME_W;
  const y1 = topNorm * FRAME_H;
  const y2 = bottomNorm * FRAME_H;
  return {
    classId: 0,
    label,
    friendlyName: label,
    confidence: 0.9,
    group,
    direction: cxNorm < 0.35 ? 'left' : cxNorm > 0.65 ? 'right' : 'ahead',
    distance,
    heightRatio: bottomNorm - topNorm,
    box: { x1, y1, x2, y2 },
  };
}

describe('LaneGuidance', () => {
  test('ignores objects entirely in the upper third of the frame', () => {
    const scores = computeLaneScores(
      [makeDet('sign', 0.5, 0.05, 0.28)],
      FRAME_W,
      FRAME_H
    );
    expect(scores).toEqual({ left: 0, centre: 0, right: 0 });
  });

  test('centre + left blocked -> Path looks clearer on the right', () => {
    const tracker = new LaneGuidanceTracker();
    const res = tracker.evaluate(
      [makeDet('person', 0.5, 0.4, 0.95), makeDet('chair', 0.16, 0.45, 0.9)],
      FRAME_W,
      FRAME_H,
      5,
      1000
    );
    expect(res.scores.centre).toBeGreaterThanOrEqual(0.35);
    expect(res.scores.left).toBeGreaterThanOrEqual(0.35);
    expect(res.guidance).toBe('Path looks clearer on the right');
    expect(res.arrow).toBe('right');
  });

  test('centre + right blocked -> Path looks clearer on the left', () => {
    const tracker = new LaneGuidanceTracker();
    const res = tracker.evaluate(
      [makeDet('person', 0.5, 0.4, 0.95), makeDet('chair', 0.84, 0.45, 0.9)],
      FRAME_W,
      FRAME_H,
      5,
      1000
    );
    expect(res.guidance).toBe('Path looks clearer on the left');
    expect(res.arrow).toBe('left');
  });

  test('all lanes blocked -> Blocked ahead, stop', () => {
    const tracker = new LaneGuidanceTracker();
    const res = tracker.evaluate(
      [
        makeDet('wall', 0.16, 0.4, 0.95),
        makeDet('person', 0.5, 0.4, 0.95),
        makeDet('car', 0.84, 0.4, 0.95),
      ],
      FRAME_W,
      FRAME_H,
      5,
      1000
    );
    expect(res.guidance).toBe('Blocked ahead, stop');
    expect(res.isStop).toBe(true);
    expect(res.arrow).toBe('stop');
  });

  test('both sides blocked while centre clear -> Obstacles on both sides, slow down', () => {
    const tracker = new LaneGuidanceTracker();
    const res = tracker.evaluate(
      [makeDet('chair', 0.15, 0.45, 0.9), makeDet('table', 0.85, 0.45, 0.9)],
      FRAME_W,
      FRAME_H,
      5,
      1000
    );
    expect(res.guidance).toBe('Obstacles on both sides, slow down');
  });

  test('requires 3 consecutive clear frames before saying Path looks clear ahead', () => {
    const tracker = new LaneGuidanceTracker();
    const f1 = tracker.evaluate([], FRAME_W, FRAME_H, 5, 1000);
    const f2 = tracker.evaluate([], FRAME_W, FRAME_H, 5, 1500);
    const f3 = tracker.evaluate([], FRAME_W, FRAME_H, 5, 2000);

    expect(f1.guidance).toBeNull();
    expect(f2.guidance).toBeNull();
    expect(f3.guidance).toBe('Path looks clear ahead');
  });

  test('FPS below 2 -> Scanning is slow, walk very slowly', () => {
    const tracker = new LaneGuidanceTracker();
    const res = tracker.evaluate([], FRAME_W, FRAME_H, 1.5, 1000);
    expect(res.guidance).toBe('Scanning is slow, walk very slowly');
  });

  test('throttles identical recommendations for 3 seconds', () => {
    const tracker = new LaneGuidanceTracker();
    const blocked = [
      makeDet('person', 0.5, 0.4, 0.95),
      makeDet('chair', 0.16, 0.45, 0.9),
    ];
    const r1 = tracker.evaluate(blocked, FRAME_W, FRAME_H, 5, 1000);
    const r2 = tracker.evaluate(blocked, FRAME_W, FRAME_H, 5, 2500);
    const r3 = tracker.evaluate(blocked, FRAME_W, FRAME_H, 5, 4100);
    expect(r1.guidance).toBe('Path looks clearer on the right');
    expect(r2.guidance).toBeNull();
    expect(r3.guidance).toBe('Path looks clearer on the right');
  });

  test('never outputs forbidden words "safe" or "clear of everything"', () => {
    const tracker = new LaneGuidanceTracker();
    const samples = [
      tracker.evaluate([], FRAME_W, FRAME_H, 1.0, 1000),
      tracker.evaluate([makeDet('person', 0.5, 0.4, 0.95)], FRAME_W, FRAME_H, 5, 2000),
      tracker.evaluate(
        [makeDet('chair', 0.15, 0.4, 0.95), makeDet('chair', 0.85, 0.4, 0.95)],
        FRAME_W,
        FRAME_H,
        5,
        3000
      ),
      tracker.evaluate([], FRAME_W, FRAME_H, 5, 4000),
      tracker.evaluate([], FRAME_W, FRAME_H, 5, 4500),
      tracker.evaluate([], FRAME_W, FRAME_H, 5, 5000),
    ];
    for (const s of samples) {
      if (s.guidance) {
        const lower = s.guidance.toLowerCase();
        expect(lower).not.toContain('safe');
        expect(lower).not.toContain('clear of everything');
      }
    }
  });
});
