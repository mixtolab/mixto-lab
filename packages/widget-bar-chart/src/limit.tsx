/**
 * The level all the bars are measured against, written at its height (ADR 0336). Whoever looks may
 * move it if whoever builds the page allows it: with the pointer or with the arrows, and only for
 * them.
 */
import type { ChartHandle } from "@mixto/charts";
import type { PlotRoom } from "@mixto/widgets-kit/plot-columns";
import { type PointerEvent, useEffect, useRef, useState } from "react";

const HEIGHT = 22;
const AIR = 7;
const GRIP = 10;
/** Into how many steps the height of the plot is split. */
const STEPS = 100;

/** A round step for what the plot goes from and to: 1, 2 or 5 of some power of ten. */
export function stepFor(span: number): number {
  const rough = Math.abs(span) / STEPS;
  if (!(rough > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(rough));
  return ([1, 2, 5].find((one) => one * power >= rough) ?? 10) * power;
}

const inSteps = (value: number, step: number) => {
  const decimals = Math.max(0, -Math.floor(Math.log10(step)));
  return Number((Math.round(value / step) * step).toFixed(decimals));
};

export function Limit({
  chart,
  room,
  start,
  value,
  name,
  text,
  onMove,
}: {
  chart: ChartHandle | null;
  room: PlotRoom;
  /** Where the columns start: it goes against them. */
  start: number;
  value: number;
  name: string;
  text: string;
  onMove: ((value: number) => void) | undefined;
}) {
  const box = useRef<SVGSVGElement>(null);
  const [y, setY] = useState<number | null>(null);
  // The chart goes last: where its value is, is known once it is drawn with it.
  useEffect(() => {
    let frame = 0;
    const read = () => {
      const height = chart?.heightOf(value) ?? null;
      setY(height);
      if (chart && height === null) frame = requestAnimationFrame(read);
    };
    read();
    const element = box.current;
    if (!element || typeof ResizeObserver === "undefined") return () => cancelAnimationFrame(frame);
    const sized = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(read);
    });
    sized.observe(element);
    return () => {
      cancelAnimationFrame(frame);
      sized.disconnect();
    };
  });
  const height = box.current?.clientHeight ?? 0;
  const [top, bottom] = [chart?.valueAt(0) ?? null, chart?.valueAt(height) ?? null];
  const range = top !== null && bottom !== null && top > bottom ? { from: bottom, to: top } : null;
  const step = range ? stepFor(range.to - range.from) : 1;
  const move = (next: number) => {
    if (!range || !onMove) return;
    const kept = inSteps(Math.min(range.to, Math.max(range.from, next)), step);
    if (kept !== value) onMove(kept);
  };
  const drag = (event: PointerEvent<SVGGElement>) => {
    const own = box.current?.getBoundingClientRect();
    const next = own && chart?.valueAt(event.clientY - own.top);
    if (next !== null && next !== undefined) move(next);
  };
  const width = room.widthOf(text) + AIR * 2 + (onMove ? GRIP : 0);
  const left = Math.max(room.inset / 2, start - width);
  const pill = `M${left + 5} ${-HEIGHT / 2}h${width - 10}q5 0 5 5v${HEIGHT - 10}q0 5 -5 5h${10 - width}q-5 0 -5 -5v${10 - HEIGHT}q0 -5 5 -5z`;
  const drawn = (
    <>
      <path d={pill} className="fill-card stroke-border-strong stroke-(length:--mx-border-thin)" />
      {onMove ? (
        <path
          d={`M${left + AIR} -2.5h6M${left + AIR} 2.5h6`}
          className="fill-none stroke-muted-foreground stroke-(length:--mx-border-thin)"
        />
      ) : null}
      <text
        x={left + width - AIR}
        dy="0.35em"
        textAnchor="end"
        className="numeric fill-foreground text-caption font-emphasis"
      >
        {text}
      </text>
    </>
  );
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: what it draws is named by its handle, a slider.
    <svg
      ref={box}
      aria-hidden={onMove ? undefined : "true"}
      className="pointer-events-none absolute inset-0 size-full"
    >
      {y === null ? null : onMove && range ? (
        <g
          role="slider"
          tabIndex={0}
          aria-label={name}
          aria-orientation="vertical"
          aria-valuemin={range.from}
          aria-valuemax={range.to}
          aria-valuenow={value}
          aria-valuetext={text}
          transform={`translate(0 ${y})`}
          className="pointer-events-auto cursor-ns-resize touch-none outline-none focus-visible:[&>path:first-child]:stroke-ring focus-visible:[&>path:first-child]:stroke-(length:--mx-border-thick)"
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.focus();
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) drag(event);
          }}
          onKeyDown={(event) => {
            const by = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
            if (by === undefined) return;
            event.preventDefault();
            move(value + by * step);
          }}
        >
          {drawn}
        </g>
      ) : (
        <g transform={`translate(0 ${y})`}>{drawn}</g>
      )}
    </svg>
  );
}
