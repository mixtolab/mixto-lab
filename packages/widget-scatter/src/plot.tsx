/**
 * The drawing (ADR 0413): what is usual as a soft surface that crosses it, and over it the points
 * that go out, each one with its name and its figure. What somebody points at is drawn on top, so
 * that thousands of points are not drawn again.
 */
import type { ChartTheme } from "@mixto/core";
import { EntranceContext } from "@mixto/widgets-kit/entrance";
import {
  type KeyboardEvent,
  memo,
  type PointerEvent,
  type ReactNode,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { type Dots, nearest } from "./dots";
import type { Box, Frame, Mark } from "./frame";
import { expectedAt, type Label, type Labels, type Written } from "./labels";
import type { Quadrant, ScatterOptions } from "./options";
import type { Paint } from "./paint";
import { type Point, placing, type Reading, type Usual } from "./read";
import type { Sayer } from "./say";

/** How much of a color a surface has: what is written over it has to be read. */
export const SURFACE = 0.13;
const GROUP_SURFACE = 0.1;
/** What is behind when something else was asked about. */
const BEHIND = "opacity-15";
const LINE = "fill-none stroke-(length:--mx-border-thin)";
const HEAVY = "fill-none stroke-(length:--mx-stroke-spark)";
const WRITTEN = "numeric text-caption";
/** Over a surface and over other points, what is written keeps the paper around it. */
const NAME = `${WRITTEN} fill-card-foreground stroke-card stroke-(length:--mx-border-thick) font-emphasis [paint-order:stroke]`;
const QUIET = `${WRITTEN} fill-muted-foreground stroke-card stroke-(length:--mx-border-thick) [paint-order:stroke]`;
const AXIS = `${WRITTEN} fill-muted-foreground`;
const SAMPLES = 40;
/** A group is a bit wider than where its first and last ones are. */
const GROUP_AIR = 6;

const round = (value: number) => Math.round(value * 10) / 10;
const clamp = (value: number, from: number, to: number) => Math.max(from, Math.min(to, value));
const boxPath = ([left, top, right, bottom]: Box) =>
  `M${round(left)} ${round(top)}H${round(right)}V${round(bottom)}H${round(left)}Z`;

/** Everything the drawing is made from. While it is the same object, nothing is drawn again. */
export interface PlotParts {
  readonly reading: Reading;
  readonly frame: Frame;
  readonly labels: Labels;
  readonly dots: Dots;
  readonly paint: Paint;
  readonly say: Sayer;
  readonly chosen: ScatterOptions;
  readonly theme: ChartTheme;
  /** What the rest of the page is about, or what somebody left told apart. */
  readonly asked: readonly number[];
  /** Whether one is among those asked about: all of them, if nothing was. */
  readonly isLit: (point: Point) => boolean;
  readonly isLoud: (point: Point) => boolean;
  /** Where what is written starts at the left and ends at the right. */
  readonly inset: number;
}

/** Where what is usual leaves the drawing, to go on to its line of the list. */
export function exitOf({ reading, frame }: Pick<PlotParts, "reading" | "frame">) {
  const all = reading.usual.find(({ group }) => group === null)?.follow;
  if (!all) return null;
  const end = all.at(frame.back(frame.right));
  const at = (v: number) => clamp(frame.up(v), frame.top, frame.bottom);
  return [at(end + all.high), at(end + all.low)] as const;
}

function Band({ parts, usual }: { parts: PlotParts; usual: Usual }) {
  const { frame, paint, chosen, reading, isLit } = parts;
  const { group, follow, box } = usual;
  const own = group !== null && paint.tinted;
  const color = own ? paint.hue(group) : paint.normal;
  const first = group === null ? undefined : reading.groups[group]?.points[0];
  const behind = first && !isLit(first) ? BEHIND : undefined;
  if (box) {
    const [left = 0, right = 0] = box.x.map((u) => clamp(frame.across(u), frame.left, frame.right));
    const [bottom = 0, top = 0] = box.y.map((v) => clamp(frame.up(v), frame.top, frame.bottom));
    return (
      <path
        data-scatter-usual="box"
        d={boxPath([left, top, right, bottom])}
        fill={color}
        fillOpacity={SURFACE}
        className={behind}
      />
    );
  }
  if (!follow) return null;
  const [from, to] =
    group === null
      ? [frame.left, frame.right]
      : [frame.across(usual.from) - GROUP_AIR, frame.across(usual.to) + GROUP_AIR];
  const along = Array.from({ length: SAMPLES + 1 }, (_, at) => from + ((to - from) * at) / SAMPLES);
  const line = (away: number) =>
    along.map((x) => `${round(x)} ${round(frame.up(follow.at(frame.back(x)) + away))}`);
  return (
    <g className={behind}>
      <path
        data-scatter-usual="band"
        d={`M${line(follow.high).join("L")}L${line(follow.low).reverse().join("L")}Z`}
        fill={color}
        fillOpacity={group === null ? SURFACE : GROUP_SURFACE}
      />
      {chosen.showLine ? (
        <path
          data-scatter-expected=""
          d={`M${line(0).join("L")}`}
          stroke={own ? color : undefined}
          strokeOpacity={0.55}
          strokeDasharray="4 4"
          className={`${HEAVY} ${own ? "" : "stroke-card-foreground"}`}
        />
      ) : null}
    </g>
  );
}

/** The four parts, with the one that matters as the surface. */
function Corners({ parts: { reading, frame, paint, chosen } }: { parts: PlotParts }) {
  const { cut, counts } = reading;
  const { left, right, top, bottom } = frame;
  const x = cut.x === null ? null : frame.across(placing[chosen.xScale].to(cut.x));
  const y = cut.y === null ? null : frame.up(placing[chosen.yScale].to(cut.y));
  const star = chosen.star === "none" || !counts ? null : chosen.star;
  const lines = [
    x === null || !Number.isFinite(x) ? "" : `M${round(x)} ${top}V${bottom}`,
    y === null || !Number.isFinite(y) ? "" : `M${left} ${round(y)}H${right}`,
  ].join("");
  return (
    <>
      {star && x !== null && y !== null ? (
        <path
          data-scatter-usual="corner"
          d={boxPath([
            star.endsWith("Right") ? x : left,
            star.startsWith("bottom") ? y : top,
            star.endsWith("Right") ? right : x,
            star.startsWith("bottom") ? bottom : y,
          ])}
          fill={paint.normal}
          fillOpacity={SURFACE}
        />
      ) : null}
      {lines === "" ? null : (
        <path
          data-scatter-cut=""
          d={lines}
          strokeOpacity={0.5}
          strokeDasharray="4 4"
          className={`${HEAVY} stroke-card-foreground`}
        />
      )}
    </>
  );
}

const CORNERS: readonly Quadrant[] = ["topLeft", "topRight", "bottomLeft", "bottomRight"];

function CornerNames({ parts: { reading, frame, say, chosen } }: { parts: PlotParts }) {
  const { counts } = reading;
  if (!counts) return null;
  return CORNERS.map((corner) => {
    const name = chosen[corner]?.trim() || null;
    if (name === null && !chosen.showCounts) return null;
    const isLeft = corner.endsWith("Left");
    const count = counts[corner];
    return (
      <text
        key={corner}
        data-scatter-corner={corner}
        x={isLeft ? frame.left + 6 : frame.right - 6}
        y={corner.startsWith("top") ? frame.top + 14 : frame.bottom - 7}
        textAnchor={isLeft ? "start" : "end"}
        className={corner === chosen.star ? NAME : QUIET}
      >
        {name === null ? say.points(count) : name}
        {name !== null && chosen.showCounts ? (
          <tspan dx={5} className="font-regular">
            {say.count(count)}
          </tspan>
        ) : null}
      </text>
    );
  });
}

const TURN = { top: 0, right: 90, bottom: 180, left: -90 } as const;

function Shape({
  mark: { x, y, edge },
  color,
  radius,
  opacity,
}: {
  mark: Mark;
  color: string;
  radius: number;
  /** `null`: one that goes out, with the paper around it. */
  opacity: number | null;
}) {
  if (edge) {
    return (
      <path
        data-scatter-far={edge}
        d="M0 -5.5L5 3.5H-5Z"
        transform={`translate(${round(x)} ${round(y)}) rotate(${TURN[edge]})`}
        fill={color}
      />
    );
  }
  return (
    <circle
      data-scatter-point={opacity === null ? "out" : ""}
      cx={round(x)}
      cy={round(y)}
      r={round(radius)}
      fill={color}
      fillOpacity={opacity ?? undefined}
      className={opacity === null ? "stroke-card stroke-(length:--mx-stroke-spark)" : undefined}
    />
  );
}

const Say = ({ said, className }: { said: Written; className: string }) => (
  <text x={said.x} y={said.y} textAnchor={said.anchor} className={className}>
    {said.text}
  </text>
);

function Name({ label, parts }: { label: Label; parts: PlotParts }) {
  const { paint, isLit, reading } = parts;
  const { mark, x, y, anchor, text, figure, loud, thread } = label;
  const color = paint.of(mark.point);
  // At the top and at the bottom it is how much it is, and not how far it goes from what is usual.
  const isItself = reading.kind === "follow" && (mark.edge === "top" || mark.edge === "bottom");
  const isColored = !paint.tinted && mark.point.off !== 0 && !isItself;
  return (
    <g className={isLit(mark.point) ? undefined : BEHIND}>
      {thread === null ? null : (
        <path d={thread} className={`${LINE} stroke-muted-foreground opacity-70`} />
      )}
      <text
        data-scatter-name={loud ? "out" : ""}
        x={x}
        y={y}
        textAnchor={anchor}
        className={loud ? NAME : QUIET}
      >
        {text}
        {figure === "" ? null : (
          <tspan
            dx={4}
            fill={isColored ? paint.ink(color) : undefined}
            className={`font-regular ${isColored ? "" : loud ? "fill-muted-foreground" : "fill-card-foreground"}`}
          >
            {figure}
          </tspan>
        )}
      </text>
    </g>
  );
}

function Axes({ parts: { frame, say, inset, chosen, theme } }: { parts: PlotParts }) {
  const { left, right, top, bottom, width, xTicks, yTicks } = frame;
  return (
    <>
      {chosen.showGrid ? (
        <path
          data-scatter-grid=""
          d={[
            ...yTicks.map(({ at }) => `M${left} ${round(at)}H${right}`),
            ...xTicks.map(({ at }) => `M${round(at)} ${top}V${bottom}`),
          ].join("")}
          stroke={theme.grid}
          className={LINE}
        />
      ) : null}
      <text x={inset} y={15} className={AXIS}>
        {say.y.heading}
      </text>
      {yTicks.map(({ at, text }) => (
        <text key={at} x={left - 8} y={round(at + 4)} textAnchor="end" className={AXIS}>
          {text}
        </text>
      ))}
      {xTicks.map(({ at, text }) => (
        <text key={at} x={round(at)} y={bottom + 15} textAnchor="middle" className={AXIS}>
          {text}
        </text>
      ))}
      <text
        x={right === width ? width - 8 : right}
        y={bottom + 32}
        textAnchor="end"
        className={AXIS}
      >
        {say.x.heading}
      </text>
    </>
  );
}

/** A drawing in the pixels it takes on the page: what is written in it keeps the size of the theme. */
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
      // A pixel that is missing or left over below does not make it narrower.
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-0 block size-full overflow-visible fill-none"
    >
      {children}
    </svg>
  );
}

const Drawing = memo(function Drawing({ parts }: { parts: PlotParts }) {
  const id = useId();
  const { reading, frame, labels, dots, paint, chosen, asked } = parts;
  const { left, right, top, bottom, marks } = frame;
  const { kind, usual, typical } = reading;
  const placeOf = (x: number) => round((x - left) / (right - left || 1));
  const cross =
    kind === "few" && reading.points.length > 2
      ? [
          `M${round(frame.across(placing[chosen.xScale].to(typical.x)))} ${top}V${bottom}`,
          `M${left} ${round(frame.up(placing[chosen.yScale].to(typical.y)))}H${right}`,
        ].join("")
      : null;
  // Those asked about go over the others.
  const quiet = dots.dots.filter(({ loud }) => !loud);
  const loud = dots.dots.filter((one) => one.loud);
  const byLight = <T extends { readonly lit: boolean }>(list: readonly T[]) =>
    [list.filter(({ lit }) => !lit), list.filter(({ lit }) => lit)] as const;
  const [behind, before] = byLight(quiet);
  const drawn = (list: typeof quiet) =>
    list.map(({ mark, radius }) => (
      <Shape
        key={mark.point.at}
        mark={mark}
        color={paint.of(mark.point)}
        radius={radius}
        opacity={dots.opacity}
      />
    ));
  const nameOf = new Map(labels.labels.map((label) => [label.mark.point.at, label]));
  const stems = new Set(labels.stems);
  const alone = new Set(loud.map(({ mark }) => mark.point.at));
  return (
    <>
      <div data-enter="line" className="absolute inset-0">
        <Sheet frame={frame}>
          <clipPath id={id}>
            <path d={boxPath([left, top, right, bottom])} />
          </clipPath>
          <Axes parts={parts} />
          <g clipPath={`url(#${id})`}>
            {usual.map((one) => (
              <Band key={one.group ?? "all"} parts={parts} usual={one} />
            ))}
            {kind === "corners" ? <Corners parts={parts} /> : null}
            {cross === null ? null : (
              <path
                data-scatter-middle=""
                d={cross}
                strokeOpacity={0.4}
                strokeDasharray="4 4"
                className={`${LINE} stroke-card-foreground`}
              />
            )}
          </g>
          <g className={BEHIND}>{drawn(behind)}</g>
          {drawn(before)}
        </Sheet>
      </div>
      <Sheet frame={frame}>
        {byLight(loud).flatMap((list) =>
          list.map(({ mark, radius, lit }) => {
            const label = nameOf.get(mark.point.at);
            return (
              <g
                key={mark.point.at}
                data-enter="column"
                data-enter-at={placeOf(mark.x)}
                className={lit ? undefined : BEHIND}
              >
                {stems.has(mark) && mark.edge === null ? (
                  <path
                    data-scatter-stem=""
                    d={`M${round(mark.x)} ${round(expectedAt(frame, mark.point, chosen))}V${round(mark.y)}`}
                    stroke={paint.of(mark.point)}
                    strokeOpacity={0.6}
                    className={HEAVY}
                  />
                ) : null}
                <Shape mark={mark} color={paint.of(mark.point)} radius={radius} opacity={null} />
                {label && lit ? <Name label={label} parts={parts} /> : null}
              </g>
            );
          }),
        )}
        {labels.labels
          .filter(({ mark }) => !alone.has(mark.point.at))
          .map((label) => (
            <g key={label.mark.point.at} data-enter="column" data-enter-at={placeOf(label.mark.x)}>
              <Name label={label} parts={parts} />
            </g>
          ))}
        {asked.map((at) => {
          const mark = marks[at];
          return mark ? <Ring key={at} mark={mark} radius={dots.loudRadius} of="asked" /> : null;
        })}
        <g data-enter="column" data-enter-at={1}>
          {labels.expected ? <Say said={labels.expected} className={QUIET} /> : null}
          {labels.middles.map((said) => (
            <Say key={said.anchor} said={said} className={QUIET} />
          ))}
          {labels.groups.map((said) => (
            <Say key={said.group} said={said} className={NAME} />
          ))}
          <CornerNames parts={parts} />
        </g>
      </Sheet>
    </>
  );
});

function Ring({ mark, radius, of }: { mark: Mark; radius: number; of: "asked" | "pointed" }) {
  return (
    <circle
      data-scatter-ring={of}
      cx={round(mark.x)}
      cy={round(mark.y)}
      r={round(radius + 3)}
      className={`${HEAVY} stroke-card-foreground`}
    />
  );
}

/** From the one pointed at to its two axes, with its figure on each. */
function Pointed({
  parts,
  mark,
  widthOf,
}: {
  parts: PlotParts;
  mark: Mark;
  widthOf: (text: string) => number;
}) {
  const { frame, say, dots } = parts;
  const { left, right, bottom } = frame;
  const [x, y] = [round(mark.x), round(mark.y)];
  const [across, up] = [say.x.bareOf(mark.point), say.y.bareOf(mark.point)];
  const wide = widthOf(across) + 10;
  const middle = clamp(mark.x, left + wide / 2, right - wide / 2);
  // A figure of the axis that would be half covered by this one is covered whole.
  const covered = frame.xTicks
    .map(({ at, text }) => [at - widthOf(text) / 2 - 2, at + widthOf(text) / 2 + 2] as const)
    .filter(([from, to]) => from < middle + wide / 2 && to > middle - wide / 2);
  const from = Math.min(middle - wide / 2, ...covered.map(([start]) => start));
  const to = Math.max(middle + wide / 2, ...covered.map(([, end]) => end));
  return (
    <Sheet frame={frame}>
      <path
        d={`M${x} ${y}V${bottom}M${x} ${y}H${left}`}
        strokeDasharray="2 3"
        strokeOpacity={0.55}
        className={`${LINE} stroke-card-foreground`}
      />
      <Ring mark={mark} radius={dots.loudRadius} of="pointed" />
      <path d={boxPath([from, bottom + 2, to, bottom + 20])} className="fill-card" />
      <text
        x={round(middle)}
        y={bottom + 15}
        textAnchor="middle"
        className={`${WRITTEN} fill-card-foreground font-emphasis`}
      >
        {across}
      </text>
      <path
        d={boxPath([left - 12 - widthOf(up), mark.y - 9, left - 4, mark.y + 9])}
        className="fill-card"
      />
      <text
        x={left - 8}
        y={round(mark.y + 4)}
        textAnchor="end"
        className={`${WRITTEN} fill-card-foreground font-emphasis`}
      >
        {up}
      </text>
    </Sheet>
  );
}

const STEPS: Readonly<Record<string, readonly ["x" | "y", -1 | 1]>> = {
  ArrowRight: ["x", 1],
  ArrowLeft: ["x", -1],
  ArrowUp: ["y", 1],
  ArrowDown: ["y", -1],
};

export function Plot({
  parts,
  spot,
  widthOf,
  label,
  onSpot,
  onPick,
}: {
  parts: PlotParts;
  spot: Mark | null;
  widthOf: (text: string) => number;
  label: string;
  /** `by` tells a hand that looks from a keyboard, which has to be told aloud. */
  onSpot: (point: Point | null, by: "pointer" | "keys") => void;
  onPick: (point: Point | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const entrance = useContext(EntranceContext);
  // It is drawn once its room is measured: it was not there when the cell began.
  useLayoutEffect(() => {
    if (box.current) entrance?.late(box.current);
  }, [entrance]);
  const { frame, isLoud, isLit } = parts;
  /** In the order they are met going across, and going up. */
  const orders = useMemo(() => {
    const sorted = (by: (mark: Mark) => number, then: (mark: Mark) => number) =>
      [...frame.marks].sort((a, b) => by(a) - by(b) || then(a) - then(b));
    return {
      x: sorted(
        ({ x }) => x,
        ({ y }) => -y,
      ),
      y: sorted(
        ({ y }) => -y,
        ({ x }) => x,
      ),
    };
  }, [frame]);
  const at = (event: PointerEvent<HTMLElement>) => {
    const place = event.currentTarget.getBoundingClientRect();
    return nearest(
      frame,
      ((event.clientX - place.left) / (place.width || 1)) * frame.width,
      ((event.clientY - place.top) / (place.height || 1)) * frame.height,
      isLoud,
      isLit,
    );
  };
  const look = (event: PointerEvent<HTMLElement>) => onSpot(at(event)?.point ?? null, "pointer");
  const walk = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      onSpot(null, "keys");
      onPick(null);
    }
    const edge = event.key === "Home" ? 0 : event.key === "End" ? frame.marks.length - 1 : null;
    const step = STEPS[event.key];
    if (edge === null && !step) return;
    event.preventDefault();
    if (edge !== null || !step) {
      onSpot(orders.x[edge ?? 0]?.point ?? null, "keys");
      return;
    }
    const order = orders[step[0]];
    const now = spot ? order.indexOf(spot) : -1;
    const next = now < 0 ? (step[1] > 0 ? 0 : order.length - 1) : now + step[1];
    onSpot(order[clamp(next, 0, order.length - 1)]?.point ?? null, "keys");
  };
  return (
    <div ref={box} data-scatter-plot="" className="absolute inset-0">
      <Drawing parts={parts} />
      {spot ? <Pointed parts={parts} mark={spot} widthOf={widthOf} /> : null}
      <button
        type="button"
        aria-label={label}
        onPointerMove={look}
        onPointerDown={look}
        onPointerLeave={(event) => {
          // A finger that lifts has not stopped looking.
          if (event.pointerType !== "touch") onSpot(null, "pointer");
        }}
        onKeyDown={walk}
        onBlur={() => onSpot(null, "keys")}
        onClick={() => onPick(spot?.point ?? null)}
        className="absolute inset-0 touch-pan-y cursor-default appearance-none border-0 bg-transparent p-0 focus-visible:-outline-offset-(--mx-border-focus-width)"
      />
    </div>
  );
}
