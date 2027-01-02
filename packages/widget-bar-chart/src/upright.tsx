/**
 * Bars that stand with their figures in columns (ADR 0336): the date or the name, the figure, the
 * bar and what it goes against share a column, as wide as its figure needs. What each bar has over
 * what it is measured against, or lacks to get there, is what is painted.
 */
import type { ChartHandle, ChartPick } from "@mixto/charts";
import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { WidgetChart } from "@mixto/widgets-kit/chart";
import { ACCENTS, type GoodWhen } from "@mixto/widgets-kit/choices";
import { type ColumnGroup, gather, isShaded, stackColumn } from "@mixto/widgets-kit/columns";
import {
  amountOf,
  type FiguresView,
  type FigureTranslate,
  figuresView,
  type Measure,
  marksOf,
  measureOf,
  type SharedTranslate,
  type ShownLine,
} from "@mixto/widgets-kit/figures";
import type { ColumnLevel } from "@mixto/widgets-kit/gathered";
import { barSample, lineSample, paletteFill } from "@mixto/widgets-kit/legend";
import { drawnRows, levelsAgainst, type TriedLevel } from "@mixto/widgets-kit/named-columns";
import { toNumber, type Writers } from "@mixto/widgets-kit/numbers";
import {
  aroundOf,
  type CardLine,
  PlotCard,
  type PlotChart,
  PlotColumns,
  type PlotRoom,
  type PlotRow,
} from "@mixto/widgets-kit/plot-columns";
import { Pointed } from "@mixto/widgets-kit/pointed";
import { isRoomy, type SeriesPart, type SeriesPlan, seriesOption } from "@mixto/widgets-kit/series";
import { type ReactNode, useMemo, useState } from "react";
import { Limit } from "./limit";
import { type BarContrast, type BarPart, type Seen, sharesOf, sumOf } from "./model";
import type { BarOptions } from "./options";

/** The texts of the columns, in the language of the screen. */
export interface UprightTexts {
  readonly figures: Parameters<typeof figuresView>[4];
  readonly total: string;
  readonly share: string;
  /** What a bar has over what it goes against, and what it lacks: more or less, or for its goal. */
  readonly over: (goal: boolean) => string;
  readonly under: (goal: boolean) => string;
  /** Said of the column that is not over yet. */
  readonly open: string;
  readonly label: string;
  readonly chart: string;
  readonly pick: (full: string) => string;
  readonly tell: (name: string) => string;
}

export interface UprightAsked {
  readonly view: WidgetResult;
  readonly keys: Measure;
  readonly seen: Seen;
  /** The part that is told apart, if one is. */
  readonly told: BarPart | null;
  /** What the figures are of: a series, one of them or their total; with none, of each one. */
  readonly own: { readonly name: string; readonly measure: Measure } | null;
  readonly contrasts: readonly BarContrast[];
  readonly contrast: BarContrast | null;
  /** What each of several series goes against, by its key. */
  readonly beside: ReadonlyMap<string, BarContrast>;
  readonly tried: readonly TriedLevel[];
  readonly chosen: BarOptions;
  readonly goodWhen: GoodWhen;
  readonly restName: string;
  readonly onContrast: (key: string) => void;
  readonly onTell: (key: string | null) => void;
}

/** The figures of the columns that fit, or `null`: then the bars go some other way. */
export function columnsFor(
  asked: UprightAsked,
  room: PlotRoom,
  write: Writers,
  environment: Parameters<typeof figuresView>[3],
  texts: UprightTexts,
): (FiguresView & Pick<TriedLevel, "level">) | null {
  const { keys, seen, told, own, contrasts, contrast, tried, chosen, goodWhen } = asked;
  const lines: ShownLine[] = own
    ? [{ key: "own", name: own.name, swatch: undefined, projected: null, ...own.measure }]
    : seen.shown.map((one) => ({
        ...one.own,
        key: one.key,
        name: one.part.name,
        swatch: one.swatch,
        projected: null,
        choose: {
          chosen: told?.key === one.key,
          label: texts.tell(one.part.name),
          run: () => asked.onTell(told?.key === one.key ? null : one.key),
        },
      }));
  const judged = own ? contrasts : [];
  const found = figuresView(
    {
      lines,
      contrasts: judged,
      chosen: contrast,
      choose: asked.onContrast,
      differences: chosen.differences,
      showValues: chosen.showValues,
      columnDays: "auto",
      changeDecimals: chosen.changeDecimals,
      goodWhen,
      form: chosen.form,
      keys: keys.values,
      axis: keys.column,
      columns: tried,
      margins: chosen.margins,
      more: (groups, row) => {
        const rows: PlotRow[] = [];
        if (own && contrast && chosen.showComparedValue) {
          const levels = levelsAgainst(own.measure, contrast, groups);
          rows.push({ key: "compared", name: contrast.lead, ...row(contrast.column, levels) });
        }
        if (seen.together === "stack" && told && chosen.showShare) {
          const all = sumOf(seen.shown.map((one) => one.own.values));
          const stacked = stackColumn(seen.shown.map((one) => one.own.column));
          rows.push({
            key: "share",
            name: texts.share,
            figures: groups.map((group) => {
              // The part may add up over several rows while another one of the stack does not.
              const value = toNumber(gather(told.own.column, told.own.values, group));
              const whole = toNumber(gather(stacked, all, group));
              const known = value !== null && value !== undefined && whole;
              return { text: known ? write.share(value / whole) : "–" };
            }),
          });
        }
        const [first, second] = seen.shown;
        if (seen.together === "pair" && first && second && chosen.differences !== "none") {
          const apart = groups.map((group) =>
            amountOf(
              gather(first.own.column, first.own.values, group),
              gather(second.own.column, second.own.values, group),
            ),
          );
          const like = groups.map((group) => gather(first.own.column, first.own.values, group));
          rows.push({
            key: "apart",
            name: texts.figures.difference,
            ...row(first.own.column, apart, undefined, { withSign: true, like }),
          });
        }
        return rows;
      },
    },
    room,
    write,
    environment,
    texts.figures,
    chosen.figures === "both" ? marksOf(lines, chosen.form, chosen.axes, write) : [],
  );
  if (!found) return null;
  const level = tried.find(({ groups }) => groups === found.groups)?.level ?? "row";
  // What is not over is not judged: what it lacks is still to come.
  const open = chosen.lastIsOpen ? found.groups.length - 1 : null;
  const below = found.below.map((row) => ({
    ...row,
    figures: row.figures.map((figure, at) =>
      at === open ? { ...figure, tone: undefined } : figure,
    ),
  }));
  const now = keys.column?.type === "date" && chosen.lastInFull ? found.groups.length - 1 : null;
  return {
    ...found,
    level,
    heads: found.heads.map((head, at) => ({
      ...head,
      ...(at === now ? { now: true } : {}),
      ...(at === open ? { under: texts.open } : {}),
    })),
    // With several, each one is told by its color: they go under the bars, beside each other.
    above: own ? found.above : [],
    below: own ? below : [...found.above, ...below],
  };
}

/** What is needed to know how the bars go, whether they stand over figures or are read on an axis. */
export type BarsAsked = Pick<
  UprightAsked,
  "keys" | "seen" | "told" | "contrast" | "beside" | "chosen" | "goodWhen" | "restName"
>;

/** The plan of these bars: how strong each one goes and what it is measured against. */
export function barsPlan(
  asked: BarsAsked,
  { groups, level }: { readonly groups: readonly ColumnGroup[]; readonly level: ColumnLevel },
  plan: SeriesPlan,
  picked: ColumnGroup | null,
): SeriesPlan {
  const { keys, seen, told, contrast, beside, chosen, goodWhen } = asked;
  const last = groups.length - 1;
  const inside = ({ from, to }: ColumnGroup) =>
    picked !== null && picked.from <= from && to <= picked.to;
  const now = chosen.lastInFull && last >= 0 && keys.column?.type === "date" ? [last] : [];
  const lit = picked ? groups.flatMap((group, at) => (inside(group) ? [at] : [])) : now;
  const full = chosen.fill === "full" && !picked ? true : lit;
  const open = chosen.lastIsOpen && last >= 0 ? [last] : undefined;
  const [one, other] = seen.shown;
  const against = (
    part: BarPart,
  ): Pick<NonNullable<SeriesPart["pieces"]>, "against" | "kind" | "place" | "bad"> => {
    if (seen.together === "pair" && one && other) {
      // With all of them in full color, each one is its color and nothing else.
      if (chosen.fill === "full") return {};
      const values = (part === one ? other : one).own;
      return { against: levelsAgainst(values, values, groups), kind: "peer" };
    }
    const what = seen.together === "one" ? contrast : (beside.get(part.key) ?? null);
    if (!what || seen.together === "stack") return {};
    return {
      against: levelsAgainst(part.own, what, groups),
      // One level for each day is not one for each week: each column has to reach its own.
      kind: what.kind === "limit" && level !== "row" ? "goal" : what.kind,
      place: what.color && ACCENTS.indexOf(what.color),
      bad: what.kind === "limit" && goodWhen === "up",
    };
  };
  const strength = (part: BarPart) =>
    told && told !== part ? "behind" : seen.together === "stack" ? "part" : undefined;
  // The one that is told apart goes at the base, where it is compared from one column to another.
  const order =
    seen.together === "stack" && told
      ? [told, ...seen.shown.filter((part) => part !== told)]
      : seen.shown;
  const all = { references: [], valueBands: [], periodBands: [], annotations: [] };
  return {
    ...plan,
    series: order.map((part) => ({
      ...part.part,
      tone: undefined,
      compared: undefined,
      pieces: {
        ...against(part),
        full: told === null ? full : told === part || undefined,
        strength: strength(part),
        open,
      },
    })),
    // A band or a level is of each row: in a column of several, it would be another one.
    marks:
      level === "row"
        ? {
            ...plan.marks,
            annotations: plan.marks.annotations.flatMap((note) => {
              const series = order.findIndex(({ part }) => part.position === note.series);
              return series < 0 ? [] : [{ ...note, series }];
            }),
          }
        : all,
    rest: { name: asked.restName, drawn: chosen.rest === "hidden" ? "none" : chosen.rest },
    reach: { from: chosen.axes.minimum, to: chosen.axes.maximum },
  };
}

/** The same, over the figures of its columns. */
export function columnsPlan(
  asked: UprightAsked,
  { groups, level, split }: Pick<FiguresView, "groups" | "split"> & Pick<TriedLevel, "level">,
  plan: SeriesPlan,
  picked: ColumnGroup | null,
  inset: number,
): SeriesPlan {
  const { seen, contrast, chosen } = asked;
  const bars = barsPlan(asked, { groups, level }, plan, picked);
  const single = seen.together === "one" && !chosen.bySign;
  // The level all of them go against is drawn by the bars, from the first column on.
  const drawn = contrast?.kind === "limit" && seen.together === "one" ? contrast.key : null;
  return {
    ...bars,
    series: bars.series.map((part) => ({
      ...part,
      pieces: { ...part.pieces, quietUnder: single },
    })),
    marks: {
      ...bars.marks,
      references: bars.marks.references.filter((_, at) => drawn !== `reference:${at}`),
    },
    columns: { start: split.start, inset, scale: chosen.figures === "both" },
    // Whether it is seen is said by the columns.
    showValueAxis: true,
  };
}

/** The same bars, read on an axis: the ones they go against are said when they are pointed at. */
export function axisPlan(
  asked: BarsAsked,
  rows: number,
  plan: SeriesPlan,
  compared: ((name: string) => string) | null,
): SeriesPlan {
  const { seen, contrast, chosen, told } = asked;
  const groups = Array.from({ length: rows }, (_, at) => ({ from: at, to: at }));
  const bars = barsPlan(asked, { groups, level: "row" }, plan, null);
  // A bar that lies has nothing measured on it, and the line of a level is drawn as a reference.
  const bare = chosen.horizontal || contrast?.kind === "limit";
  const plain = chosen.fill === "full" && told === null;
  return {
    ...bars,
    series: [
      ...bars.series.map((part) => {
        const pieces = bare ? { ...part.pieces, against: undefined, kind: undefined } : part.pieces;
        const nothing = chosen.horizontal || (plain && !pieces?.against);
        return {
          ...part,
          pieces: nothing ? undefined : pieces,
          compared: compared?.(part.name),
        };
      }),
      ...seen.quiet.map(({ part }) => ({
        ...part,
        type: "line" as const,
        stack: null,
        // Only a bar is colored by its sign.
        bySign: undefined,
        tone: undefined,
        unseen: true,
      })),
    ],
  };
}

/** The figures of the columns as they are drawn: one per bar. */
interface Drawn {
  readonly rows: WidgetResult;
  readonly own: Measure | null;
  readonly contrast: BarContrast | null;
}

/** What is said of a column when it is pointed at. */
function UprightCard({
  asked,
  drawn,
  at,
  title,
  write,
  t,
  shared,
  texts,
}: {
  asked: UprightAsked;
  drawn: Drawn;
  at: number;
  title: string;
  write: Writers;
  t: FigureTranslate;
  shared: SharedTranslate;
  texts: UprightTexts;
}) {
  const { seen, own, chosen, goodWhen } = asked;
  const { shown, together } = seen;
  if (together === "one" && own && drawn.own) {
    const open = chosen.lastIsOpen && at === drawn.rows.rows.length - 1;
    const swatch = shown[0]?.swatch;
    const againstSample = lineSample({ inColumns: true, color: drawn.contrast?.color });
    return (
      <Pointed
        row={at}
        title={title}
        lines={[{ ...drawn.own, key: "own", name: own.name, swatch, projected: null }]}
        // Its dates are those of all the columns, and this is only one of them.
        contrast={drawn.contrast && { ...drawn.contrast, lead: drawn.contrast.name }}
        swatches={{ own: swatch ?? "", against: againstSample }}
        chosen={{ ...chosen, goodWhen: open ? "neither" : goodWhen }}
        write={write}
        t={t}
        shared={shared}
        note={at === drawn.rows.restRow ? null : undefined}
      />
    );
  }
  const measures = shown.map(({ part }) => measureOf(drawn.rows, part.slot, part.position));
  const column = measures[0]?.column;
  const text = (value: unknown, sign = false, of = column) =>
    write.value(of, chosen.form, sign)(value);
  const amounts = measures.map((measure) => measure.values[at]);
  const shares =
    together === "stack"
      ? sharesOf(drawn.rows, {
          column: stackColumn(measures.map((measure) => measure.column)),
          values: amounts,
        })
      : null;
  const lines = shown.map((one, order): CardLine => {
    const share = shares?.[order] ?? null;
    const amount = text(amounts[order], false, measures[order]?.column);
    return {
      key: one.key,
      name: one.part.name,
      swatch: one.swatch,
      strong: asked.told === null || asked.told === one,
      text: share === null ? amount : `${amount} · ${write.share(share)}`,
    };
  });
  const apart = together === "pair" ? amountOf(amounts[0], amounts[1]) : null;
  const total = together === "stack" ? sumOf(amounts.map((amount) => [amount]))[0] : null;
  const outcome =
    apart !== null
      ? { name: texts.figures.difference, text: text(apart, true) }
      : toNumber(total) !== null
        ? { name: texts.total, text: text(total) }
        : null;
  return (
    <PlotCard
      title={title}
      lines={lines}
      outcome={outcome && { key: "outcome", strong: true, ...outcome }}
      note={null}
    />
  );
}

/** At the foot of the names; where a scale takes their place, in a line over all of it. */
const KEY_PLACES = {
  names: "pointer-events-none absolute bottom-2 left-0 max-w-28 flex-col gap-1 pl-card",
  over: "flex-wrap gap-x-3 gap-y-1 px-card pb-2",
} as const;

/** What each piece of a bar is. */
function PieceKey({
  place,
  contrast,
  swatch,
  strong,
  texts,
}: {
  place: keyof typeof KEY_PLACES;
  contrast: BarContrast;
  swatch: string;
  /** All the bars go in full color, and so does what they have over. */
  strong: boolean;
  texts: UprightTexts;
}) {
  const goal = contrast.kind === "goal";
  const { color } = contrast;
  return (
    <ul
      aria-hidden="true"
      className={`m-0 flex list-none text-caption text-muted-foreground ${KEY_PLACES[place]}`}
    >
      {goal ? (
        <li className="flex items-center gap-2">
          <span
            className={`h-0.5 w-2 shrink-0 ${color ? paletteFill(ACCENTS.indexOf(color)) : "bg-foreground"}`}
          />
          <span className="truncate">{contrast.name}</span>
        </li>
      ) : null}
      <li className="flex items-center gap-2">
        <span className={`${strong ? "" : "opacity-50"} ${swatch}`} />
        {texts.over(goal)}
      </li>
      <li className="flex items-center gap-2">
        <span
          className={
            color
              ? `${barSample(color)} opacity-30`
              : "size-2 shrink-0 rounded-theme-small border-t-(length:--mx-border-thin) border-chart-guide bg-chart-muted/40"
          }
        />
        {texts.under(goal)}
      </li>
    </ul>
  );
}

export function Upright({
  asked,
  figures,
  plan,
  room,
  picked,
  onPick,
  onOpen,
  onMove,
  onSelect,
  format,
  locale,
  write,
  t,
  shared,
  texts,
}: {
  asked: UprightAsked;
  figures: NonNullable<ReturnType<typeof columnsFor>>;
  plan: SeriesPlan;
  room: PlotRoom;
  /** The rows someone chose. */
  picked: ColumnGroup | null;
  onPick: (rows: ColumnGroup | null) => void;
  /** Opens the rows of a column that is of several. */
  onOpen: ((column: number) => void) | undefined;
  /** Moves the level all of them are measured against. */
  onMove: ((value: number) => void) | undefined;
  /** What the click on a bar does in the page, by the plan that is drawn. */
  onSelect: (drawn: WidgetResult, plan: SeriesPlan) => ((pick: ChartPick) => void) | undefined;
  write: Writers;
  t: FigureTranslate;
  shared: SharedTranslate;
  texts: UprightTexts;
} & Pick<WidgetViewProps<ReactNode>, "format" | "locale">) {
  const [chart, setChart] = useState<ChartHandle | null>(null);
  const { view, own, contrast, keys, seen, chosen } = asked;
  const { groups, level } = figures;
  const { currency } = format.environment;
  const drawn = useMemo((): Drawn => {
    const measure = own && {
      column: own.measure.column,
      values: groups.map((group) => gather(own.measure.column, own.measure.values, group)),
    };
    return {
      rows: drawnRows(view, groups),
      own: measure,
      contrast:
        own && contrast
          ? { ...contrast, values: levelsAgainst(own.measure, contrast, groups) }
          : null,
    };
  }, [view, own, contrast, groups]);
  const bars = useMemo(
    () => columnsPlan(asked, figures, plan, picked, room.inset),
    [asked, figures, plan, picked, room.inset],
  );
  const option = useMemo(() => {
    const margins = isRoomy(chosen.margins) ? aroundOf(room, chosen.margins) : undefined;
    return seriesOption(drawn.rows, { ...bars, margins }, currency);
  }, [drawn, bars, currency, room, chosen.margins]);
  const single = groups.map((_, at) => ({ from: at, to: at }));
  const inside = groups.flatMap(({ from, to }, at) =>
    picked && picked.from <= from && to <= picked.to ? [at] : [],
  );
  const [first] = inside;
  const last = inside.at(-1);
  const limit = contrast?.kind === "limit" && level === "row" && seen.together === "one";
  const value = limit ? toNumber(contrast.values.find((one) => toNumber(one) !== null)) : null;
  const paints =
    seen.together === "one" && !limit && drawn.contrast?.values.some((one) => one !== null);
  const scaled = chosen.figures === "both";
  const pieces =
    paints && contrast && chosen.showLegend ? (
      <PieceKey
        place={scaled ? "over" : "names"}
        contrast={contrast}
        swatch={seen.shown[0]?.swatch ?? ""}
        strong={chosen.fill === "full" && picked === null}
        texts={texts}
      />
    ) : null;
  return (
    <>
      {scaled ? pieces : null}
      <PlotColumns
        room={room}
        split={figures.split}
        count={groups.length}
        groups={single}
        heads={figures.heads}
        corner={{ title: chosen.axes.categoryTitle, text: figures.corner }}
        place={chosen.tablePlace}
        dated={chosen.axes.showCategories}
        ruled={chosen.axes.gridLines}
        strips={[
          {
            key: "bars",
            label: texts.label,
            above: figures.above,
            below: figures.below,
            chart: ({ onPoint, pointing }: PlotChart) => (
              <>
                <WidgetChart
                  option={option}
                  label={texts.chart}
                  locale={locale}
                  format={format}
                  // A column of several rows is none of them: the page would be filtered by its first day.
                  onPick={level === "row" ? onSelect(drawn.rows, bars) : undefined}
                  onPoint={onPoint}
                  pointing={pointing}
                  onReady={setChart}
                />
                {scaled ? null : pieces}
                {limit && value !== null ? (
                  <Limit
                    chart={chart}
                    room={room}
                    start={figures.split.start}
                    value={value}
                    name={contrast.name}
                    text={write.value(contrast.column, chosen.form)(value)}
                    onMove={onMove}
                  />
                ) : null}
              </>
            ),
          },
        ]}
        shaded={(at) => level === "row" && isShaded(chosen.shade, keys.values[at])}
        picks={{
          chosen: first === undefined || last === undefined ? null : { from: first, to: last },
          label: texts.pick,
          run: (columns) => {
            const [from, to] = [groups[columns?.from ?? -1], groups[columns?.to ?? -1]];
            onPick(from && to ? { from: from.from, to: to.to } : null);
          },
          open: level === "row" ? undefined : onOpen,
        }}
        card={
          chosen.showCard
            ? (at) => (
                <UprightCard
                  asked={asked}
                  drawn={drawn}
                  at={at}
                  title={figures.heads[at]?.full ?? ""}
                  write={write}
                  t={t}
                  shared={shared}
                  texts={texts}
                />
              )
            : null
        }
      />
    </>
  );
}
