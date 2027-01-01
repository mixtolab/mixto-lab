/**
 * A goal along its dates (ADR 0367). What adds up is a line that climbs to the goal, with an even
 * pace under it or over it and where it ends if it goes on like this. What does not is a point per
 * date, hanging from the goal or standing on it.
 */

import { Canvas, type Drawn, Layer } from "@mixto/widgets-kit/plot-canvas";
import type { PlotChart, PlotSplit } from "@mixto/widgets-kit/plot-columns";
import { useCallback, useMemo } from "react";
import type { Dated } from "./columns";
import { ticksOf } from "./columns";
import type { GoalOptions } from "./options";
import type { Run } from "./pace";
import {
  AHEAD_DASH,
  EVEN_LINE,
  GOAL_DASH,
  GOAL_LINE,
  type Hue,
  TONE_FILL,
  TONE_STROKE,
} from "./samples";
import type { Sayer } from "./say";
import { areaOf, between, crossed, lineOf, type Place } from "./shape";

/** Under the lowest place, and over the highest one: what is written of the goal goes there. */
const FOOT = 10;
const HEAD = 28;
const LINE = "stroke-(length:--mx-stroke-line)";
const RING = "stroke-card stroke-(length:--mx-border-thick)";
const TEXT = "text-caption";

interface Asked {
  readonly width: number;
  readonly split: PlotSplit;
  readonly plot: PlotChart;
  readonly chosen: GoalOptions;
  readonly say: Sayer;
  readonly hue: Hue;
  /** Write the scale at the side. */
  readonly scale: boolean;
  /** Say after the last date how far the close is from the goal. */
  readonly closes: boolean;
  readonly widthOf: (text: string) => number;
}

/** From a figure to its height. */
const scaleFor =
  (low: number, high: number, height: number, foot = FOOT) =>
  (value: number): number => {
    const span = high - low || 1;
    return height - foot - ((value - low) / span) * (height - foot - HEAD);
  };

const Dot = ({ at, className, tip = false }: { at: Place; className: string; tip?: boolean }) => (
  <circle
    data-enter={tip ? "tip" : undefined}
    cx={at.x}
    cy={at.y}
    r={tip ? 5.5 : 4.5}
    className={className}
  />
);

function Scale({
  ticks,
  x,
  y,
  say,
}: {
  ticks: readonly number[];
  x: number;
  y: (value: number) => number;
  say: Sayer;
}) {
  return ticks.map((tick) => (
    <text
      key={tick}
      x={x - 8}
      y={y(tick) + 4}
      textAnchor="end"
      className={`numeric fill-muted-foreground ${TEXT}`}
    >
      {say.amount(tick)}
    </text>
  ));
}

/** The figures of a run at the end of each of its dates: those that passed, and where they go. */
function aheadOf({ done, passed, estimate }: Run): readonly number[] {
  let total = done;
  return (estimate?.each ?? []).map((one, at, all) => {
    total += one;
    return at === all.length - 1 && passed > 0 ? (estimate?.close ?? total) : total;
  });
}

function RunDrawing({
  reading,
  asked,
}: {
  reading: Extract<Dated, { kind: "run" }>;
  asked: Asked;
}) {
  const { width, split, plot, chosen, say, hue, scale, closes, widthOf } = asked;
  const { of: run, dates } = reading;
  const { days, step } = dates;
  const { t } = say;
  const { count, passed, estimate, goal, done } = run;
  const right = width - split.end;
  const each = (right - split.start) / count;
  const range = chosen.showRange ? (estimate?.range ?? null) : null;
  const ahead = useMemo(() => aheadOf(run), [run]);
  const values = useMemo(() => [...run.run, ...ahead], [run, ahead]);
  const lowest = Math.min(0, ...values, range?.low ?? 0);
  const highest = Math.max(goal, ...values, range?.high ?? 0);
  const x = (at: number) => split.start + each * at;
  const places = useCallback(
    (height: number) => {
      const y = scaleFor(lowest, highest, height);
      return Array.from({ length: count }, (_, at) => {
        const value = values[at];
        const middle = split.start + each * (at + 0.5);
        const end = split.start + each * (at + 1);
        return { x: middle, at: value === undefined ? null : { x: end, y: y(value) } };
      });
    },
    [lowest, highest, count, values, split.start, each],
  );
  return (
    <Canvas across={width} plot={plot} places={places}>
      {({ size, lit }: Drawn) => {
        const height = size.down;
        const y = scaleFor(lowest, highest, height);
        const base = y(0);
        const [now, goalY] = [{ x: x(passed), y: y(done) }, y(goal)];
        const start = { x: x(0), y: base };
        const line = [start, ...run.run.map((value, at) => ({ x: x(at + 1), y: y(value) }))];
        const even = [start, ...run.even.map((value, at) => ({ x: x(at + 1), y: y(value) }))];
        const pairs = crossed(
          line.map(({ x: at, y: a }, index) => ({ x: at, a, b: even[index]?.y ?? a })),
        );
        const under = chosen.showPace
          ? pairs.map(({ x: at, a, b }) => ({ x: at, y: Math.max(a, b) }))
          : line;
        const coming = [now, ...ahead.map((value, at) => ({ x: x(passed + at + 1), y: y(value) }))];
        /** With another pace, each date is as far along as with this one. */
        const towards = (end: number) =>
          coming.map(({ x: at }, index) => {
            const close = estimate?.close ?? done;
            const part =
              close === done
                ? index / Math.max(1, coming.length - 1)
                : ((index === 0 ? done : (ahead[index - 1] ?? done)) - done) / (close - done);
            return { x: at, y: y(done + (end - done) * part) };
          });
        const crosses = estimate?.crosses ?? null;
        const cross = crosses === null ? null : { x: x(crosses), y: goalY };
        const off = estimate ? estimate.close - goal : 0;
        const tone = say.tone(off);
        const overTone = say.tone(1);
        const crossDay = crosses === null ? undefined : days[Math.ceil(crosses) - 1];
        const word =
          crossDay === undefined
            ? ""
            : t("crosses", { target: chosen.target, step, date: say.date(crossDay, step) });
        // What does not fit beside the other is cut to what says it, and then not written.
        const room = (cross?.x ?? right) - split.start - 28 - widthOf(word);
        const goalText = widthOf(say.goal(goal)) <= room ? say.goal(goal) : say.goalName;
        const wordFits = widthOf(goalText) <= room;
        const closeY = y(estimate?.close ?? goal);
        const mark = right + 12;
        const near = Math.abs(closeY - goalY) < 16;
        const gapY = near ? (off < 0 ? goalY + 20 : goalY - 10) : (closeY + goalY) / 2 + 4;
        const pointed = lit === null ? undefined : values[lit];
        return (
          <>
            <Layer size={size}>
              {scale ? <Scale ticks={ticksOf(reading)} x={split.start} y={y} say={say} /> : null}
              <path
                d={`M${split.start} ${base}H${right}`}
                className="stroke-border stroke-(length:--mx-border-thin)"
              />
              <path
                d={`M${now.x} 4V${height - FOOT}`}
                className="stroke-foreground/25 stroke-(length:--mx-border-thin)"
              />
              {chosen.showPace ? <path d={lineOf(even)} className={EVEN_LINE} /> : null}
              <path
                d={`M${split.start} ${goalY}H${closes ? right + 20 : right}`}
                strokeDasharray={GOAL_DASH}
                className={GOAL_LINE}
              />
              <text
                x={split.start + 8}
                y={goalY - 7}
                className={`numeric fill-foreground font-emphasis ${TEXT}`}
              >
                {goalText}
              </text>
            </Layer>
            {estimate ? (
              <Layer size={size} arrives="column">
                {range ? (
                  <path
                    d={areaOf([...towards(range.high), ...towards(range.low).toReversed()])}
                    className={`${hue.fill} opacity-15`}
                  />
                ) : null}
                {cross ? (
                  <path
                    d={areaOf([
                      cross,
                      ...coming.filter(({ x: at }) => at > cross.x),
                      { x: right, y: goalY },
                    ])}
                    className={`${TONE_FILL[overTone]} opacity-20`}
                  />
                ) : null}
                <path
                  d={lineOf(coming)}
                  strokeLinecap="round"
                  strokeDasharray={AHEAD_DASH}
                  className={`${hue.stroke} ${LINE}`}
                />
                {cross ? (
                  <>
                    <Dot
                      at={cross}
                      className={`fill-card ${TONE_STROKE[overTone]} stroke-(length:--mx-border-thick)`}
                    />
                    {wordFits ? (
                      <text
                        x={cross.x - 8}
                        y={goalY - 8}
                        textAnchor="end"
                        className={`numeric ${TONE_FILL[overTone]} font-emphasis ${TEXT}`}
                      >
                        {word}
                      </text>
                    ) : null}
                  </>
                ) : null}
                {closes && say.tidy(off) !== 0 ? (
                  <>
                    <path
                      d={`M${mark - 4} ${closeY}h8M${mark} ${closeY}V${goalY}M${mark - 4} ${goalY}h8`}
                      className={`${TONE_STROKE[tone]} stroke-(length:--mx-stroke-spark)`}
                    />
                    <text
                      x={mark + 9}
                      y={gapY}
                      className={`numeric ${TONE_FILL[tone]} font-strong ${TEXT}`}
                    >
                      {say.gap(off)}
                    </text>
                  </>
                ) : null}
              </Layer>
            ) : null}
            <Layer size={size} arrives="line">
              {chosen.fill ? (
                <>
                  <path
                    d={areaOf([...under, { x: now.x, y: base }, start])}
                    className={`${hue.fill} opacity-12`}
                  />
                  {chosen.showPace
                    ? between(pairs).map(({ over, places: piece }) => (
                        <path
                          key={`${piece[0]?.x}`}
                          d={areaOf(piece)}
                          // Lower on the page is less: over it, it goes behind.
                          className={`${TONE_FILL[say.tone(over ? -1 : 1)]} opacity-24`}
                        />
                      ))
                    : null}
                </>
              ) : null}
              <path d={lineOf(line)} strokeLinejoin="round" className={`${hue.stroke} ${LINE}`} />
              <Dot tip at={now} className={`${hue.fill} ${RING}`} />
              {lit !== null && pointed !== undefined ? (
                <Dot at={{ x: x(lit + 1), y: y(pointed) }} className={`${hue.fill} ${RING}`} />
              ) : null}
            </Layer>
          </>
        );
      }}
    </Canvas>
  );
}

/** The widest a figure hangs from its goal, and how much of its column it takes. */
const WIDEST = 10;
const PART = 0.3;
/** In a narrower column a point would touch the next one. */
const NARROW = 14;

function LevelDrawing({
  reading,
  asked,
}: {
  reading: Extract<Dated, { kind: "level" }>;
  asked: Asked;
}) {
  const { width, split, plot, chosen, say, hue, scale } = asked;
  const { of: level, values } = reading;
  const { count, passed, goals, hits } = level;
  const right = width - split.end;
  const each = (right - split.start) / count;
  const [lowest, highest] = useMemo(() => {
    const all = [...values, ...goals].filter((value) => value !== null);
    return [Math.min(...all), Math.max(...all)] as const;
  }, [values, goals]);
  const places = useCallback(
    (height: number) => {
      const y = scaleFor(lowest, highest, height, FOOT * 2);
      return Array.from({ length: count }, (_, at) => {
        const value = values[at] ?? null;
        const x = split.start + each * (at + 0.5);
        return { x, at: value === null ? null : { x, y: y(value) } };
      });
    },
    [lowest, highest, count, values, split.start, each],
  );
  const good = (at: number) => hits[at] === true && chosen.highlightReached;
  const half = Math.min(WIDEST, each * PART) / 2;
  return (
    <Canvas across={width} plot={plot} places={places}>
      {({ size, lit }) => {
        const height = size.down;
        const y = scaleFor(lowest, highest, height, FOOT * 2);
        const known = places(height).map(({ at }) => at);
        /** In pieces: over a date without a figure there is no line. */
        const line = known
          .map((at, index) => (at ? `${known[index - 1] ? "L" : "M"}${at.x} ${at.y}` : ""))
          .join("");
        /** The goal, date by date: it goes up or down where its date starts. */
        const goalLine = goals
          .map((goal, at) => {
            if (goal === null) return "";
            const from = split.start + each * at;
            const goesOn = (goals[at - 1] ?? null) !== null;
            return `${goesOn ? "V" : `M${from} `}${y(goal)}H${from + each}`;
          })
          .join("");
        const first = goals.findIndex((goal) => goal !== null);
        const firstGoal = goals[first] ?? level.goal;
        // On the side of the goal where the first figures are not.
        const over = values.slice(first, first + 2).every((value) => (value ?? 0) <= firstGoal);
        const pointed = lit === null ? null : (known[lit] ?? null);
        return (
          <>
            <Layer size={size}>
              {scale ? <Scale ticks={ticksOf(reading)} x={split.start} y={y} say={say} /> : null}
            </Layer>
            <Layer size={size} arrives="line">
              {chosen.fill
                ? known.map((at, index) => {
                    const goal = goals[index] ?? null;
                    if (!at || goal === null) return null;
                    const x = at.x;
                    return (
                      <path
                        key={x}
                        d={`M${x - half} ${y(goal)}H${x + half}V${at.y}H${x - half}Z`}
                        className={
                          good(index) ? "fill-trend-up opacity-50" : `${hue.fill} opacity-30`
                        }
                      />
                    );
                  })
                : null}
              <path d={line} strokeLinejoin="round" className={`${hue.stroke} ${LINE}`} />
            </Layer>
            <Layer size={size}>
              <path d={goalLine} strokeDasharray={GOAL_DASH} className={GOAL_LINE} />
              <text
                x={split.start + each * first + 8}
                y={y(firstGoal) + (over ? -7 : 16)}
                className={`numeric fill-foreground font-emphasis ${TEXT}`}
              >
                {say.goal(firstGoal)}
              </text>
            </Layer>
            <Layer size={size} arrives="line">
              {known.map((at, index) => {
                if (!at) return null;
                const now = index === passed - 1;
                const fill = good(index) ? "fill-trend-up" : now ? hue.fill : "fill-card";
                const edge = now
                  ? RING
                  : `${good(index) ? "stroke-trend-up" : hue.stroke} stroke-(length:--mx-border-thick)`;
                // With many dates the points would hide the line.
                if (!now && each < NARROW) return null;
                return <Dot key={at.x} at={at} tip={now} className={`${fill} ${edge}`} />;
              })}
              {pointed ? <Dot tip at={pointed} className={`${hue.fill} ${RING}`} /> : null}
            </Layer>
          </>
        );
      }}
    </Canvas>
  );
}

export const PathDrawing = ({ reading, asked }: { reading: Dated; asked: Asked }) =>
  reading.kind === "run" ? (
    <RunDrawing reading={reading} asked={asked} />
  ) : (
    <LevelDrawing reading={reading} asked={asked} />
  );
