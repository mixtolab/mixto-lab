/**
 * Several figures at once, each one on its line and all over the same lane (ADR 0376): whatever is
 * in its range falls in one column, also when each one has a range of its own. What is out of it is
 * seen on its own.
 */
import type { WidgetColumn } from "@mixto/widgets";
import { useWidth } from "@mixto/widgets-kit/measured";
import { columnLabel } from "@mixto/widgets-kit/name";
import { Layer } from "@mixto/widgets-kit/plot-canvas";
import type { PlotRoom } from "@mixto/widgets-kit/plot-columns";
import { type ReactNode, useRef, useState } from "react";
import type { BulletOptions } from "./options";
import {
  cut,
  EDGE_DASH,
  EDGE_LINE,
  GOAL_LINE,
  hueOf,
  LIMIT_LINE,
  outFill,
  RING,
  TEXT,
  zoneFill,
} from "./paint";
import { type Listed, listOf, type Placed, type Reading } from "./read";
import type { Sayer } from "./say";
import { edgesOf, spanOf, type Zone } from "./zones";

export type Names = Extract<Reading, { kind: "names" }>;

/** From how wide a cell there is room for what goes beside the drawing. */
const WITH_BACK = 560;
const WITH_RANGE = 620;
const GRID = "relative grid text-body";
const WIDE = "grid-cols-[fit-content(--spacing(60))_auto_auto_minmax(--spacing(24),1fr)_auto]";
const SMALL = "grid-cols-[fit-content(--spacing(30))_auto_auto_minmax(--spacing(20),1fr)_auto]";
const LINE = "relative col-span-full grid grid-cols-subgrid items-center px-card";
const FIGURE = "numeric whitespace-nowrap p-0 pl-4 text-right";
const RAIL = "col-start-4 relative ml-4 min-w-0 self-stretch p-0";
const CARD =
  "pointer-events-none absolute z-10 w-max min-w-44 max-w-72 rounded-theme border-(length:--mx-border-thin) border-border-strong bg-card px-3 py-2.5 text-left text-caption text-card-foreground shadow-floating";
const HEAD = 28;
const FOOT = 22;
const ROW = 24;
const MIDDLE = ROW / 2;
const DOT = 5.5;
/** Of its own range, as many times as it takes: further than this, it is only said to go on. */
const FURTHEST = { low: -1.5, high: 2.5 } as const;
const NEAREST = { low: -0.45, high: 1.45 } as const;
const AIR = 0.12;

/** From where to where the range of one goes. With one end open, it takes what its limit is. */
function rangeOf(zones: readonly Zone[]): readonly [number, number] | null {
  const good = zones.findIndex(({ is }) => is === "good");
  if (good < 0) return null;
  const [from = Number.NaN, to = Number.POSITIVE_INFINITY] = [
    zones[good]?.from,
    zones[good + 1]?.from,
  ];
  const [low, high] = [Number.isFinite(from), Number.isFinite(to)];
  if (low && high) return to > from ? [from, to] : null;
  if (high) return to > 0 ? [0, to] : [to - (Math.abs(to) || 1), to];
  return low ? [from, from + (Math.abs(from) || 1)] : null;
}

interface Axis {
  readonly low: number;
  readonly high: number;
  /** The place of a figure of a row, in what the axis is in. */
  readonly at: (row: Placed, value: number) => number;
  /** The zones that are drawn, and where each one starts. */
  readonly zones: readonly { readonly zone: Zone; readonly from: number; readonly to: number }[];
}

/** One axis for all of them: that of the figures or, with a range each, that of the ranges. */
function axisOf(reading: Names, chosen: BulletOptions, percent: boolean): Axis | null {
  const rows = reading.rows.filter(({ zones }) => zones.length > 0);
  const [first] = rows;
  if (!first) return null;
  if (reading.even) {
    const values = rows.flatMap(({ value, goal }) =>
      [value, chosen.showGoal ? goal : null].filter((one) => one !== null),
    );
    const edges = edgesOf(first.zones);
    const [low, high] = spanOf(edges, values.length > 0 ? values : edges, {
      share: percent,
      atLeast: chosen.scaleTo,
    });
    return {
      low,
      high,
      at: (_, value) => value,
      zones: first.zones.map((zone, at) => ({
        zone,
        from: Math.max(low, zone.from),
        to: Math.min(high, first.zones[at + 1]?.from ?? high),
      })),
    };
  }
  const at = (row: Placed, value: number) => {
    const range = rangeOf(row.zones);
    if (!range) return Number.NaN;
    const place = (value - range[0]) / (range[1] - range[0]);
    // With an end open it may go past it and still be in its range.
    return row.judged && !row.judged.off && value === row.value
      ? Math.min(0.97, Math.max(0.03, place))
      : place;
  };
  const known = rows
    .flatMap((row) => (row.value === null ? [] : [at(row, row.value)]))
    .filter(Number.isFinite);
  const low = Math.max(FURTHEST.low, Math.min(NEAREST.low, ...known.map((one) => one - AIR)));
  const high = Math.min(FURTHEST.high, Math.max(NEAREST.high, ...known.map((one) => one + AIR)));
  const good = first.zones.findIndex(({ is }) => is === "good");
  const [zone, before, after] = [first.zones[good], first.zones[good - 1], first.zones[good + 1]];
  return {
    low,
    high,
    at,
    zones: [
      ...(before ? [{ zone: before, from: low, to: 0 }] : []),
      ...(zone ? [{ zone, from: before ? 0 : low, to: after ? 1 : high }] : []),
      ...(after ? [{ zone: after, from: 1, to: high }] : []),
    ],
  };
}

function Lane({
  axis,
  x,
  across,
  chosen,
}: {
  axis: Axis;
  x: (at: number) => number;
  across: number;
  chosen: BulletOptions;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${across} 10`}
      preserveAspectRatio="none"
      className="absolute inset-0 size-full fill-none"
    >
      {axis.zones.map(({ zone, from, to }, at) => {
        const fill = zoneFill(zone, chosen);
        const before = axis.zones[at - 1]?.zone;
        const strong = before !== undefined && (before.is === "good") !== (zone.is === "good");
        return (
          <g key={zone.key}>
            {fill === null ? null : (
              <path
                data-lane={zone.is}
                d={`M${x(from)} 0H${x(to)}V10H${x(from)}Z`}
                className={fill}
              />
            )}
            {at === 0 ? null : (
              <path
                vectorEffect="non-scaling-stroke"
                strokeDasharray={strong ? EDGE_DASH : undefined}
                d={`M${x(from)} 0V10`}
                className={strong ? EDGE_LINE : LIMIT_LINE}
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** Where one is and, if it is out of its range, the way from its edge. */
function Mark({
  row,
  axis,
  x,
  across,
  chosen,
}: {
  row: Placed;
  axis: Axis;
  x: (at: number) => number;
  across: number;
  chosen: BulletOptions;
}) {
  const { value, judged, goal } = row;
  if (value === null) return null;
  const place = axis.at(row, value);
  if (!Number.isFinite(place)) return null;
  const pin = Math.min(across - DOT - 2, Math.max(DOT + 2, x(place)));
  const beyond = Number(place > axis.high) - Number(axis.low > place);
  const edge = judged?.edge == null ? null : x(axis.at(row, judged.edge));
  const { fill } = hueOf(chosen, judged?.off === true);
  const goalAt = chosen.showGoal && goal !== null ? axis.at(row, goal) : Number.NaN;
  const size = { across, down: ROW };
  return (
    <div className="pointer-events-none absolute inset-x-0 top-1/2 h-6 -translate-y-1/2">
      <Layer size={size} arrives="line">
        {edge !== null && chosen.fillOut && judged ? (
          <path
            data-out={judged.zone.is}
            d={`M${edge} ${MIDDLE - 9}H${pin}V${MIDDLE + 9}H${edge}Z`}
            className={outFill(judged.zone.is, chosen)}
          />
        ) : null}
        {goalAt >= axis.low && goalAt <= axis.high ? (
          <path d={`M${x(goalAt)} ${MIDDLE - 9}V${MIDDLE + 9}`} className={GOAL_LINE} />
        ) : null}
        {beyond === 0 ? (
          <circle cx={pin} cy={MIDDLE} r={DOT} className={`${fill} ${RING}`} />
        ) : (
          <path
            data-beyond=""
            d={`M${pin - beyond * 4} ${MIDDLE - 6}L${pin + beyond * 5} ${MIDDLE}L${pin - beyond * 4} ${MIDDLE + 6}Z`}
            strokeLinejoin="round"
            className={`${fill} ${RING}`}
          />
        )}
      </Layer>
    </div>
  );
}

/** What each zone is called over its column, or only the good one if not all of them fit. */
function ZoneNames({
  axis,
  x,
  across,
  widthOf,
}: {
  axis: Axis;
  x: (at: number) => number;
  across: number;
  widthOf: PlotRoom["widthOf"];
}) {
  const fit = axis.zones.every(({ zone, from, to }) => x(to) - x(from) > widthOf(zone.name) + 6);
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${across} ${HEAD}`}
      className="relative block w-full overflow-visible fill-none"
    >
      {axis.zones.map(({ zone, from, to }) => {
        const good = zone.is === "good";
        if (!fit && !good) return null;
        const name = cut(zone.name, across, widthOf);
        const half = widthOf(name) / 2;
        return (
          <text
            key={zone.key}
            x={Math.min(across - half, Math.max(half, (x(from) + x(to)) / 2))}
            y={HEAD - 10}
            textAnchor="middle"
            className={`${TEXT} ${good ? "fill-foreground font-emphasis" : "fill-muted-foreground"}`}
          >
            {name}
          </text>
        );
      })}
    </svg>
  );
}

/** The limits under their lines, when they are those of all. */
function Limits({
  axis,
  x,
  across,
  say,
  widthOf,
}: {
  axis: Axis;
  x: (at: number) => number;
  across: number;
  say: Sayer;
  widthOf: PlotRoom["widthOf"];
}) {
  const limits = axis.zones
    .slice(1)
    .map(({ from, zone }) => ({ key: zone.key, at: x(from), text: say.amount(from) }))
    .filter(({ at, text }, index, all) => {
      const before = all[index - 1];
      return !before || at - before.at > (widthOf(text) + widthOf(before.text)) / 2 + 6;
    });
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${across} ${FOOT}`}
      className="relative block w-full overflow-visible fill-none"
    >
      {limits.map(({ key, at, text }) => {
        const half = widthOf(text) / 2;
        return (
          <text
            key={key}
            x={Math.min(across - half, Math.max(half, at))}
            y={15}
            textAnchor="middle"
            className={`${TEXT} fill-muted-foreground`}
          >
            {text}
          </text>
        );
      })}
    </svg>
  );
}

export function Rows({
  reading,
  room,
  chosen,
  say,
  marked,
  locale,
  nameOf,
  card,
}: {
  reading: Names;
  room: PlotRoom;
  chosen: BulletOptions;
  say: Sayer;
  /** Those out of their range are told apart. */
  marked: boolean;
  locale: string;
  nameOf: (row: Listed) => string;
  card: ((row: Listed) => ReactNode) | null;
}) {
  const { t } = say;
  const rail = useRef<HTMLTableCellElement>(null);
  const across = useWidth(rail) ?? 0;
  const [pointed, setPointed] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const axis = axisOf(reading, chosen, say.percent);
  const listed = listOf(reading.rows, chosen, nameOf, locale);
  // What is asked to be told apart is always there to be seen.
  const beyond = marked && listed.slice(chosen.limit).some(({ judged }) => judged?.off);
  const shown = all || beyond ? listed : listed.slice(0, chosen.limit);
  const known = reading.rows.some(({ judged }) => judged?.known);
  const withRange = known && !reading.even && room.width >= WITH_RANGE;
  const withBack = known && chosen.showBack && room.width >= WITH_BACK;
  const span = axis ? axis.high - axis.low : 1;
  const x = (at: number) => (axis ? ((at - axis.low) / span) * across : 0);
  const drawn = axis !== null && across > 0;
  const limits = drawn && chosen.showScale && reading.even;
  const label: WidgetColumn | undefined = reading.label;
  return (
    <div className="min-w-0 pb-2">
      <table
        aria-label={t("list")}
        onPointerLeave={() => setPointed(null)}
        className={`${GRID} ${room.width >= WITH_BACK ? WIDE : SMALL}`}
      >
        <thead className="contents text-caption text-muted-foreground">
          <tr className={`${LINE} min-h-7 border-b-(length:--mx-border-thin) [&>th]:font-regular`}>
            <th scope="col" className="col-start-1 min-w-0 p-0 text-left">
              <span className="block truncate">{columnLabel(label, t("name"))}</span>
            </th>
            <th scope="col" className={`${FIGURE} col-start-2`}>
              {say.what}
            </th>
            {withRange ? (
              <th scope="col" className={`${FIGURE} col-start-3`}>
                {t("range")}
              </th>
            ) : null}
            <td ref={rail} aria-hidden="true" className={`${RAIL} flex items-end`}>
              {drawn && axis ? <Lane axis={axis} x={x} across={across} chosen={chosen} /> : null}
              {drawn && axis ? (
                <ZoneNames axis={axis} x={x} across={across} widthOf={room.widthOf} />
              ) : null}
            </td>
            {withBack ? (
              <th scope="col" className={`${FIGURE} col-start-5`}>
                {t("backShort")}
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody className="contents">
          {shown.map((row, index) => {
            const { value, judged, zones, key } = row;
            const off = judged?.off === true;
            return (
              <tr
                key={key}
                data-enter="row"
                data-off={off ? "" : undefined}
                data-lit={marked && off ? "" : undefined}
                onPointerEnter={() => setPointed(key)}
                onPointerDown={() => setPointed(key)}
                className={`${LINE} min-h-9 hover:bg-muted/60 data-lit:bg-primary/10 ${index === 0 ? "" : "border-t-(length:--mx-border-thin) border-border/55"}`}
              >
                <th
                  scope="row"
                  className="col-start-1 min-w-0 break-words py-1.5 text-left font-regular"
                >
                  {nameOf(row)}
                </th>
                <td
                  className={`${FIGURE} col-start-2 font-emphasis ${off && chosen.redOut ? "text-trend-down" : value === null ? "text-muted-foreground" : ""}`}
                >
                  {value === null ? "–" : say.amount(value)}
                  {judged ? <span className="sr-only"> {judged.zone.name}</span> : null}
                </td>
                {withRange ? (
                  <td className={`${FIGURE} col-start-3 text-caption text-muted-foreground`}>
                    {say.range(zones)}
                  </td>
                ) : null}
                <td aria-hidden="true" className={RAIL}>
                  {drawn && axis ? (
                    <>
                      <Lane axis={axis} x={x} across={across} chosen={chosen} />
                      <Mark row={row} axis={axis} x={x} across={across} chosen={chosen} />
                    </>
                  ) : null}
                </td>
                {withBack ? (
                  <td className={`${FIGURE} col-start-5 text-caption text-muted-foreground`}>
                    {judged && off && say.tidy(judged.out) !== 0 ? say.gap(-judged.out) : null}
                  </td>
                ) : null}
                {card && pointed === key ? (
                  <td
                    aria-hidden="true"
                    data-range-card=""
                    className={`${CARD} right-card ${index * 2 < shown.length ? "top-full" : "bottom-full"}`}
                  >
                    {card(row)}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
        {limits && axis ? (
          <tfoot aria-hidden="true" className="contents">
            <tr className={LINE}>
              <td className={RAIL}>
                <Limits axis={axis} x={x} across={across} say={say} widthOf={room.widthOf} />
              </td>
            </tr>
          </tfoot>
        ) : null}
      </table>
      {shown.length === 0 ? (
        <p className="m-0 px-card py-2 text-body text-muted-foreground">{t("none")}</p>
      ) : null}
      {listed.length > chosen.limit && !beyond ? (
        <p className="m-0 flex gap-x-2 px-card pt-1 text-body text-muted-foreground">
          {all ? null : t("others", { text: say.count(listed.length - shown.length) })}
          <button
            type="button"
            onClick={() => setAll(!all)}
            className="cursor-pointer rounded-theme-small border-0 bg-transparent p-0 font-emphasis text-primary hover:underline max-md:min-h-touch"
          >
            {t(all ? "seeFewer" : "seeAll")}
          </button>
        </p>
      ) : null}
    </div>
  );
}
