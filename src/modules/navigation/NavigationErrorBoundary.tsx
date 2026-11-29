import React from 'react';
import { Text, View } from 'react-native';

export interface NavigationErrorBoundaryProps {
  children: React.ReactNode;
  onUnavailable?: (error: Error) => void;
}

interface State {
  hasError: boolean;
}

/**
 * Error boundary around NavigationScreen so a missing native module
 * speaks "Navigation is not available" instead of crashing with a red screen.
 */
export class NavigationErrorBoundary extends React.Component<
  NavigationErrorBoundaryProps,
  State
> {
  constructor(props: NavigationErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    console.log(`[NAV] ERROR_BOUNDARY ${error.message}`);
    this.props.onUnavailable?.(error);
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <View accessible={true} accessibilityLabel="Navigation is not available">
          <Text style={{ color: '#FFFFFF' }}>Navigation is not available</Text>
        </View>
      );
    }
    return this.props.children;
  }
}
