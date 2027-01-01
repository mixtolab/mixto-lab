/**
 * A figure along its dates, over its zones (ADR 0376). The good one is a lane; what leaves it is
 * filled up to its edge, so that how far and for how long are seen at once.
 */
import { areaOf, lineOf, type Place } from "@mixto/widgets-kit/outline";
import { Canvas, Layer } from "@mixto/widgets-kit/plot-canvas";
import type { PlotChart, PlotSplit } from "@mixto/widgets-kit/plot-columns";
import { useCallback, useId, useMemo } from "react";
import type { Dated } from "./columns";
import type { BulletOptions } from "./options";
import {
  alarmText,
  cut,
  EDGE_DASH,
  EDGE_LINE,
  GOAL_LINE,
  hueOf,
  LIMIT_DASH,
  LIMIT_LINE,
  outFill,
  RING,
  TEXT,
  zoneFill,
} from "./paint";
import { farthestOf } from "./read";
import type { Sayer } from "./say";
import { edgesOf, spanOf, type Zone } from "./zones";

/** Over the highest figure and under the lowest one: what is written of them goes there. */
const AIR = 20;
const GAP = 10;
/** The least a zone takes to have its name in it, and between two limits written one over another. */
const NAMED = 16;
const LINE = "stroke-(length:--mx-stroke-line)";

/** The zones of each date, also of those that came without limits: they are still the ones before. */
function zonesByDate(reading: Dated): readonly (readonly Zone[])[] {
  let before = reading.places.find(({ zones }) => zones.length > 0)?.zones ?? [];
  return reading.places.map(({ zones }) => {
    if (zones.length > 0) before = zones;
    return before;
  });
}

/** The pieces of a line: over a date without a figure there is none. */
function piecesOf(places: readonly (Place | null)[]): readonly (readonly [number, number])[] {
  const pieces: [number, number][] = [];
  for (const [at, place] of places.entries()) {
    const last = pieces.at(-1);
    if (!place) continue;
    if (last && last[1] === at - 1) last[1] = at;
    else pieces.push([at, at]);
  }
  return pieces;
}

export function PathDrawing({
  reading,
  across,
  inset,
  split,
  plot,
  chosen,
  say,
  widthOf,
}: {
  reading: Dated;
  across: number;
  /** Where what is written starts. */
  inset: number;
  split: PlotSplit;
  plot: PlotChart;
  chosen: BulletOptions;
  say: Sayer;
  widthOf: (text: string) => number;
}) {
  const id = useId();
  const { places, now } = reading;
  const right = across - split.end;
  const each = (right - split.start) / places.length;
  const zones = useMemo(() => zonesByDate(reading), [reading]);
  const [low, high] = useMemo(() => {
    const goals = chosen.showGoal ? places.map(({ goal }) => goal) : [];
    const known = [...places.map(({ value }) => value), ...goals].filter((one) => one !== null);
    const edges = [...new Set(zones.flatMap(edgesOf))];
    return spanOf(edges, known, { tip: 0.5, share: say.percent, atLeast: chosen.scaleTo });
  }, [places, zones, chosen.showGoal, chosen.scaleTo, say.percent]);
  const yIn = useCallback(
    (height: number) => (value: number) => {
      if (value === Number.NEGATIVE_INFINITY) return height;
      if (value === Number.POSITIVE_INFINITY) return 0;
      return AIR + (1 - (value - low) / (high - low)) * (height - AIR * 2);
    },
    [low, high],
  );
  const placesIn = useCallback(
    (height: number) => {
      const y = yIn(height);
      return places.map(({ value }, at) => {
        const x = split.start + each * (at + 0.5);
        return { x, at: value === null ? null : { x, y: y(value) } };
      });
    },
    [places, split.start, each, yIn],
  );
  const [first = []] = zones;
  const far = chosen.showFarthest ? farthestOf(places) : null;
  return (
    <Canvas across={across} plot={plot} places={placesIn}>
      {({ size, lit }) => {
        const height = size.down;
        const y = yIn(height);
        const points = placesIn(height).map(({ at }) => at);
        const pieces = piecesOf(points);
        const start = (at: number) => split.start + each * at;
        /** Where a zone starts, date by date: it goes up or down where its date does. */
        const edge = (zone: number, from = 0, to = places.length - 1): Place[] =>
          Array.from({ length: to - from + 1 }, (_, step) => {
            const at = from + step;
            const level = zone >= first.length ? 0 : y(zones[at]?.[zone]?.from ?? 0);
            return [
              { x: start(at), y: level },
              // The last one goes on to the edge of the card, past the room its name may need.
              { x: at === places.length - 1 ? across : start(at + 1), y: level },
            ];
          }).flat();
        const middle = (at: number) => start(at) + each / 2;
        /** What is between the line and an edge, as far as the line goes. */
        const between = (zone: number) =>
          pieces
            .map(([from, to]) => {
              const line = points.slice(from, to + 1).flatMap((one) => (one ? [one] : []));
              const under = edge(zone, from, to).map(({ x, y: level }) => ({
                x: Math.min(middle(to), Math.max(middle(from), x)),
                y: level,
              }));
              return areaOf([...line, ...under.toReversed()]);
            })
            .join("");
        const line = pieces
          .map(([from, to]) => lineOf(points.slice(from, to + 1).flatMap((one) => one ?? [])))
          .join("");
        const good = first.flatMap(({ is }, at) => (is === "good" ? [at] : []));
        const isGood = (at: number) => good.includes(at);
        /** Up to where what leaves a zone is filled: the edge of the good one it left. */
        const home = (at: number) => {
          const below = good.findLast((one) => one < at);
          const above = good.find((one) => one > at);
          return below === undefined ? above : below + 1;
        };
        const colorOf = (at: number) => hueOf(chosen, places[at]?.judged?.off === true);
        const nameRoom = split.start - inset - GAP;
        const texts = edgesOf(first).map((value) => ({ value, text: say.bare(value) }));
        const widest = chosen.showScale
          ? Math.max(0, ...texts.map(({ text }) => widthOf(text))) + GAP
          : 0;
        const written = texts.filter(
          ({ value }, at) => at === 0 || y(texts[at - 1]?.value ?? 0) - y(value) >= NAMED - 3,
        );
        const farPlace = far === null || far === now ? null : (points[far] ?? null);
        const farText = far === null ? "" : say.amount(places[far]?.value ?? 0);
        const farHalf = widthOf(farText) / 2 + 4;
        const farOver = (places[far ?? 0]?.judged?.out ?? 0) > 0;
        const last = points[now];
        const pointed = lit === null ? null : (points[lit] ?? null);
        const goals = places.map(({ goal }) => goal);
        const goalAt = goals.findIndex((goal) => goal !== null);
        const goal = goals[goalAt] ?? null;
        const goalText = goal === null ? "" : `${say.t("goal")} ${say.amount(goal)}`;
        /** The first date where its name has the line far enough, or as far as it gets. */
        const goalFrom = () => {
          const wide = Math.ceil((widthOf(goalText) + GAP) / each);
          let best = { at: Math.max(0, goalAt), far: -1 };
          for (let at = best.at; at + wide <= places.length; at += 1) {
            const own = points.slice(at, at + wide + 1).flatMap((one) => one ?? []);
            const distance = Math.min(
              ...own.map((one) => Math.abs(one.y - y(goals[at] ?? 0) + GAP)),
            );
            if (distance > best.far) best = { at, far: distance };
            if (distance > NAMED) break;
          }
          return best.at;
        };
        const named = goal === null ? 0 : goalFrom();
        return (
          <>
            <Layer size={size}>
              <defs>
                {first.map((zone, at) => (
                  <clipPath key={zone.key} id={`${id}-${at}`}>
                    <path d={areaOf([...edge(at), ...edge(at + 1).toReversed()])} />
                  </clipPath>
                ))}
              </defs>
              {first.map((zone, at) => {
                const fill = zoneFill(zone, chosen);
                const [bottom, top] = [
                  y(zone.from),
                  at + 1 < first.length ? y(first[at + 1]?.from ?? 0) : 0,
                ];
                return (
                  <g key={zone.key}>
                    {fill === null ? null : (
                      <path
                        data-lane={zone.is}
                        d={areaOf([...edge(at), ...edge(at + 1).toReversed()])}
                        className={fill}
                      />
                    )}
                    {bottom - top >= NAMED ? (
                      <text
                        x={inset}
                        y={(bottom + top) / 2 + 4}
                        className={`${TEXT} ${zone.is === "good" ? "fill-foreground font-emphasis" : "fill-muted-foreground"}`}
                      >
                        {cut(
                          zone.name,
                          // In a tall zone the limits are over it and under it, not beside its name.
                          bottom - top >= NAMED * 2 ? nameRoom : nameRoom - widest,
                          widthOf,
                        )}
                      </text>
                    ) : null}
                  </g>
                );
              })}
              {first.slice(1).map((zone, index) => {
                const strong = isGood(index + 1) !== isGood(index);
                return Number.isFinite(zone.from) ? (
                  <path
                    key={zone.key}
                    d={lineOf(edge(index + 1))}
                    strokeDasharray={strong ? EDGE_DASH : LIMIT_DASH}
                    className={strong ? EDGE_LINE : LIMIT_LINE}
                  />
                ) : null;
              })}
              {chosen.showScale
                ? written.map(({ value, text }) => (
                    <text
                      key={value}
                      x={split.start - 8}
                      y={y(value) + 4}
                      textAnchor="end"
                      className={`${TEXT} fill-muted-foreground`}
                    >
                      {text}
                    </text>
                  ))
                : null}
            </Layer>
            <Layer size={size} arrives="line">
              {chosen.fillOut
                ? first.map((zone, at) => {
                    const to = home(at);
                    return zone.is === "good" || to === undefined ? null : (
                      <g key={zone.key} clipPath={`url(#${id}-${at})`}>
                        <path
                          data-out={zone.is}
                          d={between(to)}
                          className={outFill(zone.is, chosen)}
                        />
                      </g>
                    );
                  })
                : null}
              {first.length === 0 ? (
                <path
                  d={line}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  className={`${hueOf(chosen, false).stroke} ${LINE}`}
                />
              ) : (
                first.map((zone, at) => (
                  <g key={zone.key} clipPath={`url(#${id}-${at})`}>
                    <path
                      d={line}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      className={`${hueOf(chosen, good.length > 0 && !isGood(at)).stroke} ${LINE}`}
                    />
                  </g>
                ))
              )}
              {pieces.map(([from, to]) => {
                const alone = points[from];
                // One with nothing at its sides has no line: without its point it would not be seen.
                return from !== to || !alone || from === now ? null : (
                  <circle
                    key={from}
                    cx={alone.x}
                    cy={alone.y}
                    r={3}
                    className={colorOf(from).fill}
                  />
                );
              })}
            </Layer>
            <Layer size={size} arrives="column">
              {chosen.showGoal && goal !== null ? (
                <>
                  <path
                    d={goals
                      .map((one, at) =>
                        one === null ? "" : `M${start(at)} ${y(one)}H${start(at + 1)}`,
                      )
                      .join("")}
                    className={GOAL_LINE}
                  />
                  <text
                    x={start(named) + 6}
                    y={y(goals[named] ?? goal) - 6}
                    className={`${TEXT} fill-foreground font-emphasis`}
                  >
                    {goalText}
                  </text>
                </>
              ) : null}
              {farPlace ? (
                <g data-far="">
                  <circle
                    cx={farPlace.x}
                    cy={farPlace.y}
                    r={4}
                    className={`fill-card stroke-(length:--mx-border-thick) ${colorOf(far ?? 0).stroke}`}
                  />
                  <text
                    // On the side it left by, where the line does not go.
                    x={Math.min(across - farHalf, Math.max(split.start + farHalf, farPlace.x))}
                    y={farPlace.y + (farOver ? -GAP : GAP * 2)}
                    textAnchor="middle"
                    className={`${TEXT} ${alarmText(chosen)} font-emphasis`}
                  >
                    {farText}
                  </text>
                </g>
              ) : null}
            </Layer>
            <Layer size={size} arrives="line">
              {last ? (
                <circle
                  data-enter="tip"
                  cx={last.x}
                  cy={last.y}
                  r={5.5}
                  className={`${colorOf(now).fill} ${RING}`}
                />
              ) : null}
              {pointed && lit !== null ? (
                <circle
                  cx={pointed.x}
                  cy={pointed.y}
                  r={4.5}
                  className={`${colorOf(lit).fill} ${RING}`}
                />
              ) : null}
            </Layer>
          </>
        );
      }}
    </Canvas>
  );
}
