export type WatchdogCallback = () => void;

export class Watchdog {
  private timer: NodeJS.Timeout | null = null;
  private readonly timeoutMs: number;
  private readonly onTimeout: WatchdogCallback;

  constructor(onTimeout: WatchdogCallback, timeoutMs: number = 10000) {
    this.onTimeout = onTimeout;
    this.timeoutMs = timeoutMs;
  }

  public kick(overrideTimeoutMs?: number): void {
    this.cancel();
    const delay = overrideTimeoutMs ?? this.timeoutMs;
    this.timer = setTimeout(() => {
      this.onTimeout();
    }, delay);
  }

  public cancel(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
