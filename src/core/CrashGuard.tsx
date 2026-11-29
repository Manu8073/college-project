import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { palette } from '../ui/colors';

const CRASH_WINDOW_MS = 30000;
const MAX_CRASHES_IN_WINDOW = 3;

export interface CrashTrackerState {
  timestamps: number[];
}

export function recordCrashTimestamp(
  tracker: CrashTrackerState,
  now: number = Date.now()
): { count: number; shouldHalt: boolean } {
  tracker.timestamps = tracker.timestamps.filter((t) => now - t <= CRASH_WINDOW_MS);
  tracker.timestamps.push(now);
  const count = tracker.timestamps.length;
  return { count, shouldHalt: count >= MAX_CRASHES_IN_WINDOW };
}

export function formatCrashLog(
  error: unknown,
  screen: string,
  count: number
): string {
  const errObj = error instanceof Error ? error : new Error(String(error));
  const stackLines = (errObj.stack ?? '')
    .split('\n')
    .slice(0, 5)
    .map((l) => l.trim())
    .join(' | ');
  return `[CRASH] screen=${screen} count=${count} message="${errObj.message}" stack="${stackLines}"`;
}

export interface CrashHandlersConfig {
  getScreen: () => string;
  onRecover: (haltLoop: boolean) => void;
  tracker?: CrashTrackerState;
}

export function installGlobalErrorHandlers(config: CrashHandlersConfig): () => void {
  const tracker = config.tracker ?? { timestamps: [] };
  const handleAnyError = (err: unknown) => {
    const { count, shouldHalt } = recordCrashTimestamp(tracker);
    console.log(formatCrashLog(err, config.getScreen(), count));
    config.onRecover(shouldHalt);
  };

  const errorUtils = (globalThis as unknown as {
    ErrorUtils?: {
      getGlobalHandler?: () => (e: unknown, isFatal?: boolean) => void;
      setGlobalHandler?: (h: (e: unknown, isFatal?: boolean) => void) => void;
    };
  }).ErrorUtils;

  const prevGlobal = errorUtils?.getGlobalHandler?.();
  if (errorUtils?.setGlobalHandler) {
    errorUtils.setGlobalHandler((err: unknown) => {
      handleAnyError(err);
    });
  }

  const g = globalThis as unknown as {
    onunhandledrejection?: ((event: { reason?: unknown }) => void) | null;
  };
  const prevRejection = g.onunhandledrejection;
  g.onunhandledrejection = (event: { reason?: unknown }) => {
    handleAnyError(event?.reason ?? new Error('Unhandled promise rejection'));
  };

  return () => {
    if (errorUtils?.setGlobalHandler && prevGlobal) {
      errorUtils.setGlobalHandler(prevGlobal);
    }
    g.onunhandledrejection = prevRejection;
  };
}

interface CrashErrorBoundaryProps {
  children: React.ReactNode;
  onCrash: (error: Error, haltLoop: boolean) => void;
  tracker?: CrashTrackerState;
  getScreen?: () => string;
}

interface CrashErrorBoundaryState {
  hasError: boolean;
  halted: boolean;
}

export class CrashErrorBoundary extends React.Component<
  CrashErrorBoundaryProps,
  CrashErrorBoundaryState
> {
  private localTracker: CrashTrackerState;

  constructor(props: CrashErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, halted: false };
    this.localTracker = props.tracker ?? { timestamps: [] };
  }

  static getDerivedStateFromError(): Partial<CrashErrorBoundaryState> {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    const { count, shouldHalt } = recordCrashTimestamp(this.localTracker);
    console.log(formatCrashLog(error, this.props.getScreen?.() ?? 'unknown', count));
    this.setState({ halted: shouldHalt });
    this.props.onCrash(error, shouldHalt);
    if (!shouldHalt) {
      setTimeout(() => {
        this.setState({ hasError: false });
      }, 300);
    }
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <View style={styles.container} accessible accessibilityLabel="Recovering from error">
          <Text style={styles.title}>
            {this.state.halted
              ? 'Please close and reopen the app.'
              : 'Something went wrong. Restarting...'}
          </Text>
          {!this.state.halted ? (
            <TouchableOpacity
              style={styles.button}
              onPress={() => this.setState({ hasError: false })}
              accessibilityRole="button"
              accessibilityLabel="Return to Home"
            >
              <Text style={styles.buttonText}>Return Home</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      );
    }
    return this.props.children;
  }
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: palette.background,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  title: {
    color: palette.gold,
    fontSize: 24,
    fontWeight: '800',
    textAlign: 'center',
    marginBottom: 20,
  },
  button: {
    minHeight: 72,
    paddingHorizontal: 24,
    backgroundColor: palette.gold,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  buttonText: {
    color: palette.background,
    fontSize: 18,
    fontWeight: '800',
  },
});
