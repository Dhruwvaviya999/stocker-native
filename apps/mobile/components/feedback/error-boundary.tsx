import { Component, type ErrorInfo, type ReactNode } from 'react';
import { View } from 'react-native';

import { Text } from '@/components/ui';
import { env } from '@/lib/env';
import { createLogger } from '@/lib/logger';

import { ErrorState } from './error-state';

const log = createLogger('error-boundary');

export interface ErrorBoundaryProps {
  children: ReactNode;
  /**
   * Names the region for the log line and for the fallback's wording.
   * "Reports" produces "We couldn't display Reports."
   */
  label?: string;
  /**
   * Changing any value here clears the error and re-renders the children.
   *
   * The reason a boundary needs this: after a crash caused by bad data, the
   * user navigating somewhere else must not stay stuck on the fallback. Route
   * params are the usual thing to pass.
   */
  resetKeys?: readonly unknown[];
  /** Runs before the children are re-rendered by "Try again". */
  onReset?: () => void;
  /** Replaces the default fallback entirely. */
  fallback?: (error: Error, reset: () => void) => ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

function keysChanged(a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean {
  if (a === undefined || b === undefined) return a !== b;
  if (a.length !== b.length) return true;
  return a.some((value, index) => !Object.is(value, b[index]));
}

/**
 * Catches render-time crashes and offers a way out.
 *
 * WHAT IT IS FOR: the errors nothing else can catch. A failed request is
 * handled by React Query and shown by `ErrorState`; a validation failure is
 * handled by the form. What reaches a boundary is a genuine bug — a null
 * dereference in a card, a schema that changed shape, a bad array index — and
 * without one of these, React 19 unmounts the whole tree and leaves a white
 * screen with no way back except force-quitting the app.
 *
 * WHAT IT DOES NOT SHOW: the stack. A trace on screen tells the user nothing
 * they can act on and tells anybody looking over their shoulder rather more
 * than they should see. It goes to the log instead, where the message is
 * redacted and the trace is only printed in development.
 *
 * SCOPE: several small boundaries, not one big one. See where they are mounted
 * — the root has one so nothing can ever produce a white screen, and the signed
 * -in group has one so a crash in a screen does not take the session with it.
 * A boundary around every card would be over-engineering; a boundary around
 * only the app would mean one broken row destroys everything.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidUpdate(previous: ErrorBoundaryProps): void {
    if (this.state.error === null) return;
    if (keysChanged(previous.resetKeys, this.props.resetKeys)) {
      this.setState({ error: null });
    }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    log.error('render failed', {
      region: this.props.label ?? 'app',
      // `redact` turns an Error into "Name: message" and drops its `cause`,
      // which for an ApiError is the originating request.
      error,
      // The component stack is developer-facing and contains no user data, but
      // it is long, so it is only worth the console space in development.
      ...(env.isDev ? { componentStack: info.componentStack } : {}),
    });
  }

  private readonly reset = (): void => {
    this.props.onReset?.();
    this.setState({ error: null });
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;

    const custom = this.props.fallback;
    if (custom !== undefined) return custom(error, this.reset);

    const label = this.props.label;

    return (
      <View className="flex-1 bg-background">
        <ErrorState
          title="Something went wrong"
          description={
            label === undefined
              ? "The app couldn't display this screen."
              : `The app couldn't display ${label}.`
          }
          retryLabel="Try again"
          onRetry={this.reset}
        />
        {/*
          The message, in development only. It is the difference between a
          five-minute fix and a bug report that says "it broke" — and it is
          exactly what must never appear in a shipped build.
        */}
        {env.isDev ? (
          <Text variant="caption" tone="subtle" className="px-gutter pb-6 text-center">
            {error.message}
          </Text>
        ) : null}
      </View>
    );
  }
}
