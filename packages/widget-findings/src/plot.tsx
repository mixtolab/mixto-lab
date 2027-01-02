/**
 * The proof of what happened (ADR 0411): all its history and, over it, the window that goes from the
 * last time something like it happened until now. How wide it is says how long it has been.
 */
import { EntranceContext } from "@mixto/widgets-kit/entrance";
import {
  type KeyboardEvent,
  memo,
  type PointerEvent,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
} from "react";
import type { Frame, Written } from "./frame";
import type { Paint } from "./paint";

/** How much of its color what is behind has. */
const WINDOW = 0.06;
const AREA = 0.15;
const GONE = 0.16;
const THIN = "stroke-(length:--mx-border-thin)";
const WRITTEN = "numeric text-caption";
/** Over a line, what is written keeps the paper around it. */
const PAPER = "stroke-card stroke-(length:--mx-border-thick) [paint-order:stroke]";

/** Where somebody looks, and the place of the page that is at. */
export interface Spot {
  readonly at: number;
  readonly by: "pointer" | "keys";
  readonly x: number;
  readonly y: number;
}

function Sheet({
  frame: { width, height },
  children,
}: {
  frame: Pick<Frame, "width" | "height">;
  children: ReactNode;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-0 block size-full overflow-visible fill-none"
    >
      {children}
    </svg>
  );
}

const Said = ({ said, className }: { said: Written; className: string }) => (
  <text x={said.x} y={said.y} className={`${WRITTEN} ${className}`}>
    {said.text}
  </text>
);

const Drawing = memo(function Drawing({ frame, paint }: { frame: Frame; paint: Paint }) {
  const { left, top, bottom, width, window: seen, gone } = frame;
  const dotOf = (met: boolean) => (met ? paint.hue : paint.miss);
  return (
    <Sheet frame={frame}>
      {frame.grid.map(({ y, text }) => (
        <g key={y}>
          <path d={`M${left - 6} ${y}H${width - 10}`} className={`stroke-border ${THIN}`} />
          <text
            x={left - 12}
            y={y + 4}
            textAnchor="end"
            className={`${WRITTEN} fill-muted-foreground`}
          >
            {text}
          </text>
        </g>
      ))}
      {frame.dates.map((date) => (
        <Said
          key={`${date.x}`}
          said={date}
          className={date.strong ? "fill-card-foreground font-emphasis" : "fill-muted-foreground"}
        />
      ))}
      {gone ? (
        <path
          d={`M${gone.from} ${top - 2}H${gone.to}V${bottom}H${gone.from}Z`}
          fill={paint.miss}
          fillOpacity={GONE}
        />
      ) : null}
      <g data-enter="line" strokeLinecap="round" strokeLinejoin="round">
        {/* It is uncovered from the edge: all of it takes the same time, wherever the window is. */}
        <path d={`M${left} ${top}H${frame.right}V${bottom}H${left}Z`} />
        {seen ? (
          <>
            <path
              data-findings-window=""
              d={`M${seen.from} ${top - 2}H${seen.to}V${bottom}H${seen.from}Z`}
              fill={paint.hue}
              fillOpacity={WINDOW}
            />
            <path
              d={`M${seen.from} ${top - 1}H${seen.to}`}
              stroke={paint.hue}
              strokeLinecap="butt"
              className="stroke-(length:--mx-border-thick)"
            />
          </>
        ) : null}
        <path d={frame.area} fill={paint.hue} fillOpacity={AREA} />
        <path
          d={frame.goal}
          strokeDasharray="5 4"
          className={`stroke-card-foreground opacity-65 ${THIN}`}
        />
        <path d={frame.rival} className={`stroke-muted-foreground opacity-60 ${THIN}`} />
        <path d={frame.line} stroke={paint.soft} className="stroke-(length:--mx-stroke-spark)" />
        <path d={frame.inside} stroke={paint.hue} className="stroke-(length:--mx-stroke-spark)" />
      </g>
      {[frame.level, frame.reach].map((path, at) =>
        path === "" ? null : (
          <path
            // Each one is always in the same place.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={at}
            data-enter="column"
            data-enter-at={1}
            d={path}
            strokeDasharray="2 3"
            className={`stroke-card-foreground ${THIN}`}
          />
        ),
      )}
      {frame.steps.map(({ path, isNow, at }) => (
        <path
          key={path}
          data-enter="column"
          data-enter-at={at}
          d={path}
          strokeLinecap="round"
          stroke={isNow ? paint.hue : paint.soft}
          className="stroke-(length:--spacing)"
        />
      ))}
      {frame.goals.map(({ x, y, at, met, inWindow, isNow }) => (
        <circle
          key={x}
          data-enter="column"
          data-enter-at={at}
          data-findings-goal={met ? "met" : "missed"}
          cx={x}
          cy={y}
          r={isNow ? 4.5 : 3}
          fill={dotOf(met)}
          className={`stroke-card ${THIN} ${inWindow ? "" : "opacity-45"}`}
        />
      ))}
      {frame.now && frame.goals.length === 0 ? (
        <circle
          data-enter="column"
          data-enter-at={1}
          cx={frame.now.x}
          cy={frame.now.y}
          r={4.5}
          fill={paint.hue}
          className={`stroke-card ${THIN}`}
        />
      ) : null}
      {frame.rings.map(({ x, y, at }) => (
        <circle
          key={`${x}:${y}`}
          data-enter="column"
          data-enter-at={at}
          cx={x}
          cy={y}
          r={3.5}
          stroke={paint.hue}
          className="fill-card stroke-(length:--mx-stroke-spark)"
        />
      ))}
      {frame.labels.map((label) => (
        <g key={`${label.x}:${label.y}`} data-enter="column" data-enter-at={label.at}>
          <Said
            said={label}
            className={`${PAPER} font-emphasis ${label.strong ? "fill-card-foreground" : "fill-muted-foreground"}`}
          />
        </g>
      ))}
    </Sheet>
  );
});

const clamp = (value: number, from: number, to: number) => Math.max(from, Math.min(to, value));

export function Plot({
  frame,
  paint,
  values,
  label,
  spot,
  onSpot,
}: {
  frame: Frame;
  paint: Paint;
  values: readonly (number | null)[];
  label: string;
  spot: number | null;
  onSpot: (spot: Spot | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const entrance = useContext(EntranceContext);
  // It is drawn once its room is measured: it was not there when the cell began.
  useLayoutEffect(() => {
    if (box.current) entrance?.late(box.current);
  }, [entrance]);
  const last = values.length - 1;
  const { left, slot, top, bottom, width, height } = frame;
  const heightOf = (at: number) => {
    const value = values[at] ?? null;
    return value === null ? bottom : frame.y(value);
  };
  const look = (event: PointerEvent<HTMLElement>) => {
    const from = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - from.left) / (from.width || 1)) * width;
    const at = clamp(Math.floor((x - left) / slot), 0, last);
    onSpot({ at, by: "pointer", x: event.clientX, y: event.clientY });
  };
  const walk = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      onSpot(null);
      return;
    }
    const next = {
      ArrowLeft: (spot ?? last + 1) - 1,
      ArrowRight: (spot ?? -1) + 1,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const at = clamp(next, 0, last);
    const from = event.currentTarget.getBoundingClientRect();
    onSpot({
      at,
      by: "keys",
      x: from.left + (frame.x(at) / width) * from.width,
      y: from.top + (heightOf(at) / height) * from.height,
    });
  };
  return (
    <div ref={box} data-findings-plot="" className="relative min-w-0 flex-1">
      {/* As tall as it has to be: no style is needed to say it. */}
      <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} className="block w-full" />
      <Drawing frame={frame} paint={paint} />
      {spot === null ? null : (
        <Sheet frame={frame}>
          <path
            d={`M${frame.x(spot)} ${top}V${bottom}`}
            className={`stroke-card-foreground opacity-35 ${THIN}`}
          />
          {values[spot] == null ? null : (
            <circle
              cx={frame.x(spot)}
              cy={heightOf(spot)}
              r={5}
              className="fill-card stroke-card-foreground stroke-(length:--mx-border-thick)"
            />
          )}
        </Sheet>
      )}
      <button
        type="button"
        aria-label={label}
        onPointerMove={look}
        onPointerDown={look}
        onPointerLeave={(event) => {
          // A finger that lifts has not stopped looking.
          if (event.pointerType !== "touch") onSpot(null);
        }}
        onKeyDown={walk}
        onBlur={() => onSpot(null)}
        className="absolute inset-0 touch-pan-y cursor-default appearance-none border-0 bg-transparent p-0 focus-visible:-outline-offset-(--mx-border-focus-width)"
      />
    </div>
  );
}
