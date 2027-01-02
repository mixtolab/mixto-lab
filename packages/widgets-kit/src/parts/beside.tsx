/** The card of what is pointed at, beside the mouse and never out of the window. */
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

/** In pixels: how far from the mouse it is, and from the edges of the window. */
const FROM_MOUSE = 16;
const FROM_EDGE = 8;

export interface Point {
  readonly x: number;
  readonly y: number;
}
interface Box {
  readonly width: number;
  readonly height: number;
}

/** Under the mouse and to its right; to its left, if it would go out. */
export function besideMouse({ x, y }: Point, card: Box, window: Box): Point {
  const right = x + FROM_MOUSE;
  const isOut = right + card.width > window.width - FROM_EDGE;
  return {
    x: Math.max(FROM_EDGE, isOut ? x - FROM_MOUSE - card.width : right),
    y: Math.max(FROM_EDGE, Math.min(y + FROM_MOUSE, window.height - card.height - FROM_EDGE)),
  };
}

/**
 * Where it goes changes with every move, so it is a point of a drawing over the widget and not a
 * style: the widgets write none (ADR 0208).
 */
export function BesideMouse({ at, children }: { at: Point; children: ReactNode }) {
  const plane = useRef<SVGSVGElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<Point | null>(null);
  useLayoutEffect(() => {
    if (!plane.current || !card.current) return;
    const { left, top } = plane.current.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = card.current;
    const { innerWidth, innerHeight } = window;
    const { x, y } = besideMouse(at, { width, height }, { width: innerWidth, height: innerHeight });
    setPlace({ x: x - left, y: y - top });
  }, [at]);
  return (
    <svg
      ref={plane}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-10 size-full overflow-visible"
    >
      <foreignObject
        x={place?.x ?? 0}
        y={place?.y ?? 0}
        className={`size-1 overflow-visible ${place ? "" : "invisible"}`}
      >
        <div
          ref={card}
          data-parts-card=""
          className="w-max min-w-44 max-w-72 rounded-theme border-(length:--mx-border-thin) border-border-strong bg-card px-3 py-2.5 text-caption text-card-foreground shadow-floating"
        >
          {children}
        </div>
      </foreignObject>
    </svg>
  );
}
