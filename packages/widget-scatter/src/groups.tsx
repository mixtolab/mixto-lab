/**
 * The groups (ADR 0413): how many there are in each one, where each of them falls, how many go out
 * and the middle one of each measure. Choosing one tells its points apart; with their names in a
 * line, they are also what says whose each color is.
 */
import { textScale } from "@mixto/core";
import { useWidth } from "@mixto/widgets-kit/measured";
import { type PointerEvent, type ReactNode, useMemo, useRef } from "react";
import { reach } from "./frame";
import { HeadText } from "./head-text";
import { GROUP_LINE, type Layout } from "./layout";
import type { GroupFigure, GroupFigureChoice, ScatterOptions } from "./options";
import type { Paint } from "./paint";
import { SURFACE } from "./plot";
import { isLoud, type Point, type PointGroup, placing, type Reading, type Usual } from "./read";
import { cornerOf, type Sayer } from "./say";
import { Swatch } from "./swatch";
import { medianOf } from "./usual";

const FIGURE = "numeric whitespace-nowrap p-0 pl-3.5 text-right last:pr-card";
const HEADING = `${FIGURE} align-bottom pb-1 text-caption font-regular text-muted-foreground`;
const PICK =
  "m-0 flex w-full min-w-0 cursor-pointer appearance-none items-center gap-1.5 border-0 bg-transparent p-0 text-left text-inherit after:absolute after:inset-0 after:content-['']";
const BODY = textScale.body.size / textScale.caption.size;
const COLUMN_AIR = 15;
const LEAST_STRIP = 110;
/** Names of groups are short; a long one is cut, and said whole on pointing at it. */
const NAMES = { small: 96, middle: 192, full: 224 } as const;
const NAME_WIDTH = { small: "max-w-none", middle: "max-w-48", full: "max-w-56" } as const;

/** What is said of a group that is a figure, and not the strip. */
type Counted = Exclude<GroupFigure, "strip">;

export interface GroupsProps {
  readonly reading: Reading;
  readonly chosen: ScatterOptions;
  readonly layout: Layout;
  readonly say: Sayer;
  readonly paint: Paint;
  readonly room: {
    readonly width: number;
    readonly inset: number;
    readonly widthOf: (text: string) => number;
  };
  readonly picked: number | null;
  readonly spot: Point | null;
  readonly onPickGroup: (group: number | null) => void;
  /** All the groups, and only those that fit again. */
  readonly onMore: () => void;
  readonly onLess: () => void;
  readonly onSpot: (point: Point | null, row: Element | null) => void;
  readonly onPick: (point: Point) => void;
}

const known = (values: readonly (number | null)[]) =>
  values.filter((value): value is number => value !== null);
const loudIn = (
  { reading, chosen }: Pick<GroupsProps, "reading" | "chosen">,
  list: readonly Point[],
) => list.filter((point) => isLoud(reading, chosen.star, point)).length;

/** In the order that was chosen: first those with more that go out. Those past the cap, last. */
function orderOf(props: Pick<GroupsProps, "reading" | "chosen">) {
  const { reading, chosen } = props;
  const all = reading.groups.map((group, at) => ({ group, at, out: loudIn(props, group.points) }));
  if (chosen.groupOrder === "given") return all;
  return all.sort(
    (a, b) =>
      Number(a.group.rest) - Number(b.group.rest) ||
      (chosen.groupOrder === "out" ? b.out - a.out : 0) ||
      b.group.points.length - a.group.points.length ||
      a.at - b.at,
  );
}

function figureText({ reading, say, chosen }: GroupsProps, says: Counted, list: readonly Point[]) {
  if (says === "count") return say.count(list.length);
  if (says === "out") {
    // Only those that have some say it: a column of zeros hides them.
    const out = loudIn({ reading, chosen }, list);
    return out === 0 ? say.t("none") : say.count(out);
  }
  if (says === "gap") {
    const gaps = known(list.map(({ gap }) => gap));
    return gaps.length === 0 ? say.t("none") : say.bareGap(medianOf(gaps));
  }
  return say[says].bare(medianOf(list.map((point) => point[says])));
}

function headText({ say, chosen, reading }: GroupsProps, { says, name }: GroupFigureChoice) {
  const own = name.trim();
  if (own !== "") return own;
  const { t } = say;
  if (says === "count") return say.many;
  if (says === "out") {
    return reading.kind === "corners" && chosen.star !== "none"
      ? cornerOf(t, chosen, chosen.star)
      : t("goOut");
  }
  if (says === "gap") return t("difference");
  if (says === "strip") return reading.kind === "follow" ? t("difference") : say.y.title;
  return say[says].title;
}

/** Of those that were chosen, the ones that mean something here and that fit, in their order. */
function columnsOf(props: GroupsProps): readonly GroupFigureChoice[] {
  const { reading, chosen, layout, room, say } = props;
  const { kind } = reading;
  const tells = kind === "follow" || kind === "center" || (kind === "corners" && reading.counts);
  const asked = chosen.groupFigures.filter(({ says }) => {
    if (says === "out") return tells && !(kind === "corners" && chosen.star === "none");
    if (says === "gap") return kind === "follow";
    return says !== "strip" || layout.size !== "small";
  });
  const body = (text: string) => room.widthOf(text) * BODY;
  const widthOf = (one: GroupFigureChoice) => {
    const { says } = one;
    if (says === "strip") return LEAST_STRIP + COLUMN_AIR;
    const figures = [reading.points, ...reading.groups.map(({ points }) => points)].map((list) =>
      body(figureText(props, says, list)),
    );
    return Math.max(...figures, layout.headOf(headText(props, one)).across) + COLUMN_AIR;
  };
  const wide = new Map(asked.map((one) => [one, widthOf(one)]));
  const names = Math.min(
    NAMES[layout.size],
    Math.max(room.widthOf(say.grouped), ...reading.groups.map(({ name }) => body(name) + 14)),
  );
  const free = (list: readonly GroupFigureChoice[]) =>
    room.width - room.inset * 2 - names - list.reduce((sum, one) => sum + (wide.get(one) ?? 0), 0);
  // What gives way first is what the list and the drawing also say.
  let kept: readonly GroupFigureChoice[] = asked;
  for (const gone of ["x", "y", "gap", "out", "count"] as const) {
    if (free(kept) >= 0) break;
    if (kept.length > 1) kept = kept.filter(({ says }) => says !== gone);
  }
  return kept;
}

const DOWN = 20;
const MIDDLE = DOWN / 2;
const STRIP_AIR = 5;
/** Two that are this near are one. */
const SAME = 1.5;
const CATCH = 9;

/** From where to where the strips go: the same for all of them, so that they are compared. */
function stripScale({ reading }: Pick<GroupsProps, "reading">) {
  const of = (point: Point) => (reading.kind === "follow" ? point.gap : point.y);
  const [low, high] = reach(known(reading.points.map(of)));
  const air = (high - low) * 0.03 || 1;
  const [from, to] = [low - air, high + air];
  return {
    of,
    /** From 0 to 1. What is farther stays at the edge. */
    at: (value: number) => Math.max(0, Math.min(1, (value - from) / (to - from))),
  };
}
type StripScale = ReturnType<typeof stripScale>;

/** Where each one of a group falls, with the middle one and what is usual behind. */
function Strip({
  points,
  usual,
  scale: { of, at },
  color,
  props: { reading, chosen, paint, spot, onSpot, onPick },
}: {
  points: readonly Point[];
  usual: Usual | undefined;
  scale: StripScale;
  color: string;
  props: GroupsProps;
}) {
  const box = useRef<HTMLDivElement>(null);
  /** How wide it is, in the pixels of the page. */
  const across = useWidth(box) ?? 0;
  const x = (value: number) => STRIP_AIR + at(value) * Math.max(0, across - STRIP_AIR * 2);
  const round = (value: number) => Math.round(value * 10) / 10;
  const goesOut = (point: Point) =>
    reading.kind === "center" ? point.out.y !== 0 : isLoud(reading, chosen.star, point);
  const places = new Map<string, { x: number; count: number; out: Point | null }>();
  for (const point of points) {
    const value = of(point);
    if (value === null) continue;
    const place = x(value);
    const out = goesOut(point);
    const key = `${Math.round(place / SAME)},${out}`;
    const found = places.get(key);
    if (found) found.count += 1;
    else places.set(key, { x: place, count: 1, out: out ? point : null });
  }
  const all = [...places.values()];
  const values = known(points.map(of));
  const [from, to] = usual?.follow
    ? [usual.follow.low, usual.follow.high]
    : (usual?.box?.y.map(placing[chosen.yScale].from) ?? [null, null]);
  const isBanded = from != null && to != null && !(usual?.follow && chosen.yScale === "times");
  const near = (event: PointerEvent<SVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const place = ((event.clientX - box.left) / (box.width || 1)) * across;
    let best: Point | null = null;
    let most = CATCH;
    for (const point of points) {
      const value = of(point);
      if (value === null) continue;
      const away = Math.abs(x(value) - place) - (goesOut(point) ? 1 : 0);
      if (away < most) {
        most = away;
        best = point;
      }
    }
    return best;
  };
  const pointed = spot && points.includes(spot) ? of(spot) : null;
  return (
    <div ref={box} className="relative h-5">
      {/* The same points are reached with the keyboard in the drawing and in the list. */}
      {across > 0 ? (
        <svg
          aria-hidden="true"
          data-scatter-strip=""
          viewBox={`0 0 ${across} ${DOWN}`}
          onPointerMove={(event) => onSpot(near(event), event.currentTarget)}
          onPointerLeave={() => onSpot(null, null)}
          onClick={(event) => {
            // It is over the line of its group, which would be chosen too.
            const one = spot && points.includes(spot) ? spot : null;
            if (!one) return;
            event.stopPropagation();
            onPick(one);
          }}
          className="absolute inset-0 z-1 block size-full overflow-visible fill-none"
        >
          {isBanded ? (
            <path
              d={`M${round(x(from))} 1H${round(x(to))}V${DOWN - 1}H${round(x(from))}Z`}
              fill={paint.normal}
              fillOpacity={SURFACE}
            />
          ) : null}
          <path
            d={`M0 ${MIDDLE}H${across}`}
            className="stroke-border stroke-(length:--mx-border-thin)"
          />
          {all
            .filter(({ out }) => !out)
            .map((one) => (
              <circle
                key={one.x}
                cx={round(one.x)}
                cy={MIDDLE}
                r={3.5}
                fill={color}
                fillOpacity={Math.min(0.3 + one.count * 0.08, 0.7)}
              />
            ))}
          {all.map(({ x: place, out }) =>
            out ? (
              <circle
                key={place}
                cx={round(place)}
                cy={MIDDLE}
                r={4}
                fill={paint.of(out)}
                className="stroke-card stroke-(length:--mx-border-thin)"
              />
            ) : null,
          )}
          {values.length === 0 ? null : (
            <path
              data-scatter-median=""
              d={`M${round(x(medianOf(values)))} 1V${DOWN - 1}`}
              className="stroke-card-foreground stroke-(length:--mx-stroke-spark)"
            />
          )}
          {pointed === null ? null : (
            <circle
              cx={round(x(pointed))}
              cy={MIDDLE}
              r={6.5}
              className="stroke-card-foreground stroke-(length:--mx-stroke-spark)"
            />
          )}
        </svg>
      ) : null}
    </div>
  );
}

function StripHead({ text, median }: { text: string; median: string }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <span className="truncate">{text}</span>
      <span className="flex items-center gap-1.5">
        <svg aria-hidden="true" viewBox="0 0 2 12" className="block h-3 w-0.5 fill-none">
          <path d="M1 0V12" className="stroke-card-foreground stroke-(length:--mx-stroke-spark)" />
        </svg>
        {median}
      </span>
    </span>
  );
}

export function GroupTable(props: GroupsProps) {
  const { reading, chosen, layout, say, paint, room, picked, onPickGroup, onMore, onLess } = props;
  const { t } = say;
  // biome-ignore lint/correctness/useExhaustiveDependencies: what it reads of them all
  const columns = useMemo(() => columnsOf(props), [reading, chosen, layout, say, room]);
  const order = useMemo(() => orderOf({ reading, chosen }), [reading, chosen]);
  const scale = useMemo(() => stripScale({ reading }), [reading]);
  const count = layout.groupRows;
  const shown = order.slice(0, order.length > count ? count - 1 : count);
  const usualOf = (group: number | null) =>
    reading.usual.find((one) => one.group === (chosen.whose === "group" ? group : null));
  const hasStrip = columns.some(({ says }) => says === "strip");
  const names = `p-0 pl-card text-left font-regular ${hasStrip ? "" : "w-full max-w-0"}`;
  const cells = (list: readonly Point[], group: number | null, strong: boolean): ReactNode =>
    columns.map(({ says }, at) => {
      if (says === "strip") {
        return (
          // The place across is the identity of a column: a figure may be there twice.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          <td key={at} className="w-full p-0 pl-3.5 last:pr-card">
            <Strip
              points={list}
              usual={usualOf(group)}
              scale={scale}
              color={paint.tinted && group !== null ? paint.hue(group) : paint.normal}
              props={props}
            />
          </td>
        );
      }
      const out = says === "out" && loudIn(props, list) > 0;
      const loud = out && !paint.tinted;
      return (
        <td
          // biome-ignore lint/suspicious/noArrayIndexKey: as above
          key={at}
          className={`${FIGURE} ${strong || out || says === "gap" ? "text-foreground" : "text-muted-foreground"} ${strong || out ? "font-emphasis" : ""}`}
        >
          {loud ? (
            <svg
              aria-hidden="true"
              viewBox="0 0 8 8"
              className="mr-1.5 inline size-1.5 align-middle"
            >
              <circle
                cx={4}
                cy={4}
                r={4}
                fill={reading.kind === "corners" ? paint.star : paint.over}
              />
            </svg>
          ) : null}
          {figureText(props, says, list)}
        </td>
      );
    });
  return (
    <div
      data-scatter-groups="table"
      className="min-w-0 border-t-(length:--mx-border-thin) py-1.5 text-body"
    >
      <table className="w-full border-collapse">
        <caption className="sr-only">{t("byGroup", { name: say.grouped })}</caption>
        <thead>
          <tr className="h-9">
            <th
              scope="col"
              className={`${names} pb-1 align-bottom text-caption font-emphasis text-foreground`}
            >
              <span className={`block truncate ${NAME_WIDTH[layout.size]}`}>{say.grouped}</span>
            </th>
            {columns.map((one, at) => {
              const text = headText(props, one);
              return (
                <th
                  // biome-ignore lint/suspicious/noArrayIndexKey: as above
                  key={at}
                  scope="col"
                  className={one.says === "strip" ? `${HEADING} text-left` : HEADING}
                >
                  {one.says === "strip" ? (
                    <StripHead text={text} median={t("median")} />
                  ) : (
                    <HeadText text={text} head={layout.headOf(text)} />
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {chosen.showAll ? (
            <tr className="h-7">
              <th scope="row" className={`${names} font-emphasis`}>
                {t("whole")}
              </th>
              {cells(reading.points, null, true)}
            </tr>
          ) : null}
          {shown.map(({ group, at }) => (
            <tr
              key={at}
              data-enter="row"
              data-scatter-group={at}
              className={`relative h-7 border-t-(length:--mx-border-thin) hover:bg-muted has-[[aria-pressed=true]]:bg-primary/10 ${props.spot?.group === at ? "bg-muted" : ""}`}
            >
              <th scope="row" className={names}>
                <button
                  type="button"
                  aria-pressed={picked === at}
                  title={t("tell")}
                  onClick={() => onPickGroup(picked === at ? null : at)}
                  className={PICK}
                >
                  {paint.tinted ? <Swatch color={paint.hue(at)} /> : null}
                  <span title={group.name} className={`block truncate ${NAME_WIDTH[layout.size]}`}>
                    {group.name}
                  </span>
                </button>
              </th>
              {cells(group.points, at, false)}
            </tr>
          ))}
          {order.length > shown.length || layout.grown ? (
            <tr className="relative h-7 border-t-(length:--mx-border-thin) text-caption text-muted-foreground hover:text-foreground">
              <td colSpan={columns.length + 1} className="p-0 pl-card">
                <button
                  type="button"
                  aria-expanded={layout.grown}
                  onClick={layout.grown ? onLess : onMore}
                  className={PICK}
                >
                  {layout.grown
                    ? t("close")
                    : t("more", {
                        number: order.length - shown.length,
                        count: say.count(order.length - shown.length),
                      })}
                </button>
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

/** Their names in a line: the one that is chosen tells its points apart. */
export function GroupLine(props: GroupsProps) {
  const { reading, chosen, say, paint, picked, onPickGroup } = props;
  const { t } = say;
  const order = useMemo(() => orderOf({ reading, chosen }), [reading, chosen]);
  const counts = (group: PointGroup, out: number) =>
    out > 0
      ? t("outOf", { count: say.count(out), total: say.count(group.points.length) })
      : say.count(group.points.length);
  return (
    <div
      data-scatter-groups="row"
      className={`flex min-w-0 items-center gap-1 overflow-x-auto border-t-(length:--mx-border-thin) px-card text-caption ${GROUP_LINE.row}`}
    >
      {order.map(({ group, at, out }) => (
        <button
          key={at}
          type="button"
          aria-pressed={picked === at}
          title={t("tell")}
          onClick={() => onPickGroup(picked === at ? null : at)}
          className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-theme border-0 bg-transparent px-1.5 text-foreground hover:bg-muted aria-pressed:bg-primary/10"
        >
          {paint.tinted ? <Swatch color={paint.hue(at)} /> : null}
          {group.name}
          <span className="numeric text-muted-foreground">{counts(group, out)}</span>
        </button>
      ))}
    </div>
  );
}
