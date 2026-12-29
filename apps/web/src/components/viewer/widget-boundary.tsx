"use client";

import { Component, type ReactNode } from "react";

interface Props {
  /** With another value (new data), drawing is tried again. */
  readonly resetKey: unknown;
  readonly fallback: (retry: () => void) => ReactNode;
  readonly children: ReactNode;
}

interface State {
  readonly failed: boolean;
  readonly key: unknown;
}

/**
 * The error boundary of a widget: what its component throws on being drawn (or in its effects)
 * stays here, and the other widgets go on. It does not catch what it throws outside React (a click
 * handler or a timer of its own), which does not tear down the page either.
 */
export class WidgetBoundary extends Component<Props, State> {
  override state: State = { failed: false, key: this.props.resetKey };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: Props, state: State): State | null {
    return props.resetKey === state.key ? null : { failed: false, key: props.resetKey };
  }

  private readonly retry = () => this.setState({ failed: false });

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback(this.retry) : this.props.children;
  }
}
