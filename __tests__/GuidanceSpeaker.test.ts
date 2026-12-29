import { GuidanceSpeaker } from '../src/modules/obstacle/GuidanceSpeaker';
import type { ObstacleDetection } from '../src/modules/obstacle/obstacleUtils';

const W = 300;
const H = 300;

function makeDet(
  label: string,
  cxNorm: number,
  topNorm: number,
  bottomNorm: number,
  distance: ObstacleDetection['distance'] = 'close',
  group: ObstacleDetection['group'] = 'hazard'
): ObstacleDetection {
  const halfW = 0.14;
  return {
    classId: 0,
    label,
    friendlyName: label,
    confidence: 0.9,
    group,
    direction: cxNorm < 0.35 ? 'left' : cxNorm > 0.65 ? 'right' : 'ahead',
    distance,
    heightRatio: bottomNorm - topNorm,
    box: {
      x1: Math.max(0, cxNorm - halfW) * W,
      y1: topNorm * H,
      x2: Math.min(1, cxNorm + halfW) * W,
      y2: bottomNorm * H,
    },
  };
}

/** J1: Evaluate 2 consecutive frames (200ms apart) to confirm a stable candidate. */
function evalConfirmed(
  speaker: GuidanceSpeaker,
  dets: ObstacleDetection[],
  t: number,
  fps = 5
) {
  speaker.evaluate(dets, W, H, fps, t);
  return speaker.evaluate(dets, W, H, fps, t + 200);
}

describe('GuidanceSpeaker', () => {
  test('blocked left -> speaks object + path clear on right (after 2 consecutive frames)', () => {
    const speaker = new GuidanceSpeaker();
    const dets = [makeDet('chair', 0.16, 0.45, 0.9, 'close')];
    expect(speaker.evaluate(dets, W, H, 5, 1000).sentence).toBeNull(); // 1st frame held
    const res = speaker.evaluate(dets, W, H, 5, 1200); // 2nd consecutive frame
    expect(res.sentence).toBe('Chair on your left, close. Path looks clear on your right.');
  });

  test('blocked centre very close -> Stop + clearer side', () => {
    const speaker = new GuidanceSpeaker();
    const res = evalConfirmed(
      speaker,
      [makeDet('person', 0.5, 0.35, 0.95, 'very close')],
      1000
    );
    expect(res.isStop).toBe(true);
    expect(res.sentence).toMatch(/^Person ahead, very close\. Stop\. (Left|Right) looks clearer\.$/);
  });

  test('both sides blocked -> Obstacles on both sides. Slow down.', () => {
    const speaker = new GuidanceSpeaker();
    const res = evalConfirmed(
      speaker,
      [makeDet('chair', 0.16, 0.45, 0.9), makeDet('table', 0.84, 0.45, 0.9)],
      1000
    );
    expect(res.sentence).toBe('Obstacles on both sides. Slow down.');
  });

  test('requires 3 consecutive clear frames and throttles clear to 10s', () => {
    const speaker = new GuidanceSpeaker();
    expect(speaker.evaluate([], W, H, 5, 1000).sentence).toBeNull();
    expect(speaker.evaluate([], W, H, 5, 1500).sentence).toBeNull();
    const r3 = speaker.evaluate([], W, H, 5, 2000);
    expect(r3.sentence).toBe('Path looks clear ahead.');
    r3.commit(2000);
    expect(speaker.evaluate([], W, H, 5, 6000).sentence).toBeNull();
    const r5 = speaker.evaluate([], W, H, 5, 12500);
    expect(r5.sentence).toBe('Path looks clear ahead.');
  });

  test('fps < 2 -> Scanning is slow. Walk very slowly.', () => {
    const speaker = new GuidanceSpeaker();
    const res = evalConfirmed(speaker, [], 1000, 1.5);
    expect(res.sentence).toBe('Scanning is slow. Walk very slowly.');
  });

  test('drops duplicate sentences within 6 seconds', () => {
    const speaker = new GuidanceSpeaker();
    const dets = [makeDet('chair', 0.16, 0.45, 0.9, 'close')];
    const r1 = evalConfirmed(speaker, dets, 1000);
    r1.commit(1200);
    const r2 = speaker.evaluate(dets, W, H, 5, 4500); // >2.5s throttle, <6s dup
    const r3 = speaker.evaluate(dets, W, H, 5, 7400); // >=6s
    r3.commit(7400);
    expect(r1.sentence).toBe('Chair on your left, close. Path looks clear on your right.');
    expect(r2.sentence).toBeNull();
    expect(r3.sentence).toBe('Chair on your left, close. Path looks clear on your right.');
  });

  test('uses at most 2 objects per sentence (nearest first)', () => {
    const speaker = new GuidanceSpeaker();
    const res = evalConfirmed(
      speaker,
      [
        makeDet('bucket', 0.16, 0.65, 0.85, 'far'),
        makeDet('chair', 0.16, 0.45, 0.9, 'close'),
        makeDet('person', 0.5, 0.4, 0.9, 'close'),
      ],
      1000
    );
    expect(res.sentence).toContain('Chair');
    expect(res.sentence).toContain('Person');
    expect(res.sentence).not.toContain('Bucket');
  });

  test('never outputs forbidden words safe, free, nothing there, or all clear', () => {
    const speaker = new GuidanceSpeaker();
    const ev = (dets: ObstacleDetection[], t: number, fps = 5) => {
      const r = evalConfirmed(speaker, dets, t, fps);
      if (r.sentence) r.commit(t + 200);
      return r;
    };
    const outputs = [
      ev([], 1000, 1.2),
      ev([makeDet('chair', 0.16, 0.45, 0.9)], 4000),
      ev([makeDet('person', 0.5, 0.4, 0.95, 'very close')], 7000),
      speaker.evaluate([], W, H, 5, 10000),
      speaker.evaluate([], W, H, 5, 10500),
      speaker.evaluate([], W, H, 5, 11000),
    ];
    for (const o of outputs) {
      if (o.sentence) {
        const lower = o.sentence.toLowerCase();
        expect(lower).not.toContain('safe');
        expect(lower).not.toContain('free');
        expect(lower).not.toContain('nothing there');
        expect(lower).not.toContain('all clear');
      }
    }
  });

  test('I6/J3: wide large surface blocking all 3 lanes maps to approved Obstacles on both sides. Slow down.', () => {
    const speaker = new GuidanceSpeaker();
    const wideTable: ObstacleDetection = {
      classId: 11,
      label: 'desk',
      friendlyName: 'table',
      confidence: 0.8,
      group: 'hazard',
      direction: 'ahead',
      distance: 'close',
      heightRatio: 0.5,
      box: { x1: 10, y1: 15, x2: 290, y2: 225 },
    };
    const res = evalConfirmed(speaker, [wideTable], 1000);
    expect(res.primaryDirection).toBe('ahead');
    expect(res.sentence).toBe('Obstacles on both sides. Slow down.');
  });

  test('uncommitted (stale-dropped) sentence does not consume throttle or duplicate state', () => {
    const speaker = new GuidanceSpeaker();
    const dets = [makeDet('chair', 0.16, 0.45, 0.9, 'close')];

    // 2 frames confirm candidate, caller drops it as stale and does NOT call commit()
    const dropped = evalConfirmed(speaker, dets, 1000);
    expect(dropped.sentence).toBe('Chair on your left, close. Path looks clear on your right.');

    // 200ms later (< 2.5s throttle and < 6s duplicate suppress), valid frame still fires immediately
    const valid = speaker.evaluate(dets, W, H, 5, 1400);
    expect(valid.sentence).toBe('Chair on your left, close. Path looks clear on your right.');
    valid.commit(1400);

    // Now that it WAS committed, 200ms later IS suppressed
    const afterCommit = speaker.evaluate(dets, W, H, 5, 1600);
    expect(afterCommit.sentence).toBeNull();
  });

  test('I5/I6: large non-hazard box (>35% frame or lane) blocks clear-ahead and says nothing', () => {
    const speaker = new GuidanceSpeaker();
    const fullFrameLaptop: ObstacleDetection = {
      classId: 74,
      label: 'laptop',
      friendlyName: 'laptop',
      confidence: 0.85,
      group: 'everyday',
      direction: 'ahead',
      distance: 'close',
      heightRatio: 0.6,
      box: { x1: 20, y1: 30, x2: 280, y2: 240 },
    };
    const r1 = speaker.evaluate([fullFrameLaptop], W, H, 5, 1000);
    const r2 = speaker.evaluate([fullFrameLaptop], W, H, 5, 1200);
    const r3 = speaker.evaluate([fullFrameLaptop], W, H, 5, 1400);
    expect(r1.sentence).toBeNull();
    expect(r2.sentence).toBeNull();
    expect(r3.sentence).toBeNull();

    // Also >35% of a single lane (centre lane x=[106..213]) blocks clear-ahead
    speaker.reset();
    const oneLaneLaptop: ObstacleDetection = {
      ...fullFrameLaptop,
      heightRatio: 0.5,
      box: { x1: 110, y1: 60, x2: 210, y2: 200 },
    };
    for (let i = 0; i < 4; i++) {
      const r = speaker.evaluate([oneLaneLaptop], W, H, 5, 2000 + i * 250);
      expect(r.sentence).toBeNull();
    }
  });
});
