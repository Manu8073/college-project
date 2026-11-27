import { SpeechArbiter } from '../src/core/SpeechArbiter';
import { SpeechMessage } from '../src/core/FeatureModule';

describe('SpeechArbiter', () => {
  let spoken: SpeechMessage[] = [];
  let interruptedCount = 0;
  let arbiter: SpeechArbiter;

  beforeEach(() => {
    spoken = [];
    interruptedCount = 0;
    arbiter = new SpeechArbiter({
      onSpeak: (msg) => spoken.push(msg),
      onInterrupt: () => interruptedCount++,
    });
  });

  test('dispatches first message immediately when idle', () => {
    const msg: SpeechMessage = { text: 'Hello', priority: 'NORMAL' };
    const accepted = arbiter.enqueue(msg);

    expect(accepted).toBe(true);
    expect(spoken.length).toBe(1);
    expect(spoken[0].text).toBe('Hello');
  });

  test('higher priority interrupts lower priority currently speaking', () => {
    const normalMsg: SpeechMessage = { text: 'Reading long text...', priority: 'NORMAL' };
    const criticalMsg: SpeechMessage = { text: 'Stop! Obstacle ahead.', priority: 'CRITICAL' };

    arbiter.enqueue(normalMsg);
    expect(spoken.length).toBe(1);
    expect(interruptedCount).toBe(0);

    // CRITICAL message arrives while NORMAL is speaking
    arbiter.enqueue(criticalMsg);
    expect(interruptedCount).toBe(1);
    expect(spoken.length).toBe(2);
    expect(spoken[1].text).toBe('Stop! Obstacle ahead.');
  });

  test('does not interrupt if incoming message is lower or equal priority', () => {
    const highMsg: SpeechMessage = { text: 'Turn left in 10 meters', priority: 'HIGH' };
    const normalMsg: SpeechMessage = { text: 'Fine weather', priority: 'NORMAL' };

    arbiter.enqueue(highMsg);
    expect(spoken.length).toBe(1);

    arbiter.enqueue(normalMsg);
    expect(interruptedCount).toBe(0);
    expect(spoken.length).toBe(1); // normal queued, not spoken yet
    expect(arbiter.getQueue().length).toBe(1);
  });

  test('drops messages older than 8 seconds', () => {
    const now = 100000;
    const staleMsg: SpeechMessage = {
      text: 'Stale text',
      priority: 'NORMAL',
      timestamp: now - 9000, // 9 seconds old
    };

    const accepted = arbiter.enqueue(staleMsg, now);
    expect(accepted).toBe(false);
    expect(spoken.length).toBe(0);
  });

  test('enforces max queue size of 2 and preserves higher priority', () => {
    // Fill active speaker
    arbiter.enqueue({ text: 'Active speaker', priority: 'CRITICAL' });

    // Enqueue 2 NORMAL messages
    arbiter.enqueue({ text: 'Normal 1', priority: 'NORMAL' });
    arbiter.enqueue({ text: 'Normal 2', priority: 'NORMAL' });
    expect(arbiter.getQueue().length).toBe(2);

    // Incoming HIGH message should displace a lower priority NORMAL message
    const highMsg: SpeechMessage = { text: 'High urgent alert', priority: 'HIGH' };
    const accepted = arbiter.enqueue(highMsg);

    expect(accepted).toBe(true);
    const queue = arbiter.getQueue();
    expect(queue.length).toBe(2);
    expect(queue.some((m) => m.priority === 'HIGH')).toBe(true);
  });

  test('flush clears current message and queue on reset', () => {
    arbiter.enqueue({ text: 'Speaking', priority: 'NORMAL' });
    arbiter.enqueue({ text: 'Queued', priority: 'NORMAL' });

    expect(arbiter.getCurrentMessage()).not.toBeNull();
    expect(arbiter.getQueue().length).toBe(1);

    arbiter.flush();

    expect(arbiter.getCurrentMessage()).toBeNull();
    expect(arbiter.getQueue().length).toBe(0);
  });
});
