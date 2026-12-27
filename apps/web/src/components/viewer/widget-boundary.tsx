"use client";

import { Component, type ReactNode } from "react";

interface Props {
  /** Con otro valor (un dato nuevo), se vuelve a intentar dibujar. */
  readonly resetKey: unknown;
  readonly fallback: (retry: () => void) => ReactNode;
  readonly children: ReactNode;
}

interface State {
  readonly failed: boolean;
  readonly key: unknown;
}

/**
 * El límite de error de un widget: lo que lanza su componente al dibujarse (o en sus efectos) se
 * queda aquí, y los demás widgets siguen. No atrapa lo que lanza fuera de React (un manejador de
 * un clic o un temporizador propio), que tampoco desarma la página.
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
