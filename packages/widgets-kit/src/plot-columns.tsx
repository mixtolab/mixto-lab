"use client";

/**
 * A plot with its figures in columns (ADR 0339): the date, the point and what it is compared with
 * go one over another, so nobody has to follow a mark to a scale. The figures are a table, for
 * whoever looks and for a screen reader; the plot shares its columns (`columns` of the chart
 * layer) because both split the same room evenly.
 *
 * It says nothing of what the data is about: it receives the rows already written.
 */
import type { ChartPoint } from "@mixto/charts";
import { deltaDirection, deltaTone } from "@mixto/ui";
import {
  Fragment,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { GoodWhen } from "./choices";
import type { ColumnGroup, TablePlace } from "./columns";
import { EntranceContext } from "./entrance";
import { type Around, MARGIN_STEPS, type MarginStep, type MarginsChoice } from "./series";

/** How a figure reads: for, against or without saying it. */
export type FigureTone = "up" | "down" | "quiet" | "plain";

/** Which way a change reads, with what whoever builds the page said is good. */
export function toneOf(change: number | null, goodWhen: GoodWhen): FigureTone {
  const tone = deltaTone(deltaDirection(change, null), goodWhen);
  return tone === "success" ? "up" : tone === "danger" ? "down" : "quiet";
}

export interface PlotFigure {
  readonly text: string;
  readonly tone?: FigureTone | undefined;
}

export interface PlotRow {
  readonly key: string;
  readonly name: string;
  /** What its figures are in, if they do not say it: a currency, a unit. */
  readonly unit?: string | undefined;
  /** One per group. */
  readonly figures: readonly PlotFigure[];
  /** What it comes to, after the last column (`endsWith`). */
  readonly end?: PlotFigure | undefined;
  readonly strong?: boolean | undefined;
  /** The sample of what it is of, as it is drawn, when there is more than one. */
  readonly swatch?: string | undefined;
  /** What choosing the row does, with what it says to a screen reader. */
  readonly choose?: { readonly chosen: boolean; readonly label: string; run(): void } | undefined;
}

/**
 * The years of some months, each one where it starts: under every month they are read as one more row
 * of figures. Whoever draws them asks, because only there it is known which months are left out.
 */
export const saidOnce = (years: readonly (string | undefined)[]): (string | undefined)[] => {
  let last: string | undefined;
  return years.map((year) => {
    if (year === undefined || year === last) return undefined;
    last = year;
    return year;
  });
};

export interface PlotHead {
  readonly text: string;
  /** Over the text, in two letters: the day of the week. */
  readonly over?: string | undefined;
  /** Its year, if there are several: over the text, and only where each one starts (`saidOnce`). */
  readonly year?: string | undefined;
  /** Under the text: what tells apart one that reads the same, or says how far it goes. */
  readonly under?: string | undefined;
  /** A name, which breaks in lines; a date never does. */
  readonly breaks?: boolean | undefined;
  /** Wider than its column, over those beside it that say nothing. */
  readonly loose?: boolean | undefined;
  /** The one of now, told apart from the others. */
  readonly now?: boolean | undefined;
  /** The whole date, for a screen reader. */
  readonly full: string;
}

/** The figures and their drawing take the cell from one edge to the other. */
export const EDGE_TO_EDGE =
  "in-data-mx-cell:-mx-card in-data-mx-cell:-mb-card overflow-hidden rounded-b-theme-large";
/** What is said in a few words around a plot. */
export const PLOT_NOTE = "m-0 text-caption text-muted-foreground";

/** The widths the column of the names can take, from the narrowest. */
const NAME_WIDTHS = [
  "w-16",
  "w-20",
  "w-24",
  "w-28",
  "w-32",
  "w-36",
  "w-40",
  "w-44",
  "w-48",
  "w-52",
  "w-56",
] as const;
/** Up to which of them goes a single drawing: its rows are about one thing, which is said over it. */
const COMMON_NAMES = 6;
/** With more than one, only the name of a row says what its figures are (ADR 0361). */
export const LONG_NAMES = NAME_WIDTHS.length;
type NameWidth = (typeof NAME_WIDTHS)[number];

/** How much each step a person can choose for a margin takes, in the space of the theme. */
const MARGIN_WIDTHS = {
  none: "w-0",
  tiny: "w-2",
  small: "w-4",
  medium: "w-8",
  large: "w-16",
  huge: "w-36",
} as const satisfies Record<MarginStep, string>;
type MarginWidth = (typeof MARGIN_WIDTHS)[MarginStep];

/** What is known of the box once it is on the page. */
export interface PlotRoom {
  readonly width: number;
  /** The padding of the cell: where what is written starts. */
  readonly inset: number;
  /** The widths of `NAME_WIDTHS` in this theme. */
  readonly names: readonly number[];
  /** Those of `MARGIN_WIDTHS`. */
  readonly margins: Readonly<Record<MarginStep, number>>;
  /** How wide a figure is. */
  readonly widthOf: (text: string) => number;
}

const LETTER = "numeric text-caption font-emphasis";

/** Measures with the letter of the figures, once per text. */
function measurer(letter: Element): PlotRoom["widthOf"] {
  const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(letter);
  const pen = document.createElement("canvas").getContext("2d");
  if (pen) pen.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
  const known = new Map<string, number>();
  return (text) => {
    const before = known.get(text);
    if (before !== undefined) return before;
    const width = pen ? pen.measureText(text).width : text.length * 8;
    known.set(text, width);
    return width;
  };
}

/** The room of the box that carries `ref`, with the `PlotRuler` inside; `null` until it is seen. */
export function usePlotRoom(ref: RefObject<HTMLElement | null>): PlotRoom | null {
  const [room, setRoom] = useState<PlotRoom | null>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    const ruler = box?.querySelector("[data-plot-ruler]");
    const letter = ruler?.lastElementChild;
    if (!box || !ruler || !letter) return;
    let widthOf = measurer(letter);
    const measure = () => {
      const [inset = 0, ...sizes] = [...ruler.children].map((one) => one.clientWidth);
      const names = sizes.slice(0, NAME_WIDTHS.length);
      const stepAt = (step: MarginStep) =>
        sizes[NAME_WIDTHS.length + MARGIN_STEPS.indexOf(step)] ?? 0;
      const margins = {
        none: stepAt("none"),
        tiny: stepAt("tiny"),
        small: stepAt("small"),
        medium: stepAt("medium"),
        large: stepAt("large"),
        huge: stepAt("huge"),
      };
      const width = box.clientWidth;
      setRoom((before) =>
        before?.width === width && before.inset === inset && before.widthOf === widthOf
          ? before
          : { width, inset, names, margins, widthOf },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    // The letter of the theme may arrive later, and it is not as wide as the one that waits for it.
    let gone = false;
    void document.fonts?.ready.then(() => {
      if (gone) return;
      widthOf = measurer(letter);
      measure();
    });
    return () => {
      gone = true;
      observer.disconnect();
    };
  }, [ref]);
  return room;
}

/** The measures of the theme, on the page: a script cannot know how much a class takes. */
export function PlotRuler() {
  return (
    <div data-plot-ruler="" aria-hidden="true" className="invisible absolute h-0 overflow-hidden">
      <i className="block w-card" />
      {NAME_WIDTHS.map((width) => (
        <i key={width} className={`block ${width}`} />
      ))}
      {MARGIN_STEPS.map((step) => (
        <i key={step} className={`block ${MARGIN_WIDTHS[step]}`} />
      ))}
      <i className={LETTER} />
    </div>
  );
}

/** Up to what part of the box the names may take. */
const NAME_SHARE = 0.32;
const NAME_AIR = 8;

/** How the box is split: the names, the columns and what is left after the last one. */
export interface PlotSplit {
  readonly names: NameWidth | MarginWidth;
  /** `null`, the last column gets to the edge. */
  readonly after: MarginWidth | NameWidth | null;
  /** Where the first column starts and what is after the last one, in pixels. */
  readonly start: number;
  readonly end: number;
}

/**
 * The narrowest width where the names fit, or the widest the box allows. What a person chose for a
 * side rules: a name that does not fit is cut.
 */
export function splitOf(
  room: PlotRoom,
  names: readonly string[],
  given: Pick<MarginsChoice, "left" | "right">,
  /** The first width that may be taken, by its place, and how many there are. */
  least = 0,
  most = COMMON_NAMES,
): PlotSplit {
  const after = given.right === null ? null : MARGIN_WIDTHS[given.right];
  const end = given.right === null ? 0 : room.margins[given.right];
  if (given.left !== null) {
    return { names: MARGIN_WIDTHS[given.left], after, start: room.margins[given.left], end };
  }
  const needed = Math.max(0, ...names.map(room.widthOf)) + room.inset + NAME_AIR;
  let best = least;
  for (const [at, width] of room.names.slice(0, most).entries()) {
    if (at < least) continue;
    if (at > least && width > room.width * NAME_SHARE) break;
    best = at;
    if (width >= needed) break;
  }
  return { names: NAME_WIDTHS[best] ?? NAME_WIDTHS[0], after, start: room.names[best] ?? 0, end };
}

/** The narrowest width where what goes after the last column fits, and how much it takes. */
export function endsWith(room: PlotRoom, needed: number): Pick<PlotSplit, "after" | "end"> {
  const found = room.names.findIndex((width) => width >= needed);
  const at = found < 0 ? room.names.length - 1 : found;
  return { after: NAME_WIDTHS[at] ?? NAME_WIDTHS[0], end: room.names[at] ?? 0 };
}

/** The same room around what is not a drawing, like rows that go up to the edges of their card. */
const MARGIN_PADS = {
  top: { none: "pt-0", tiny: "pt-2", small: "pt-4", medium: "pt-8", large: "pt-16", huge: "pt-36" },
  right: {
    none: "pr-0",
    tiny: "pr-2",
    small: "pr-4",
    medium: "pr-8",
    large: "pr-16",
    huge: "pr-36",
  },
  bottom: {
    none: "pb-0",
    tiny: "pb-2",
    small: "pb-4",
    medium: "pb-8",
    large: "pb-16",
    huge: "pb-36",
  },
  left: {
    none: "pl-0",
    tiny: "pl-2",
    small: "pl-4",
    medium: "pl-8",
    large: "pl-16",
    huge: "pl-36",
  },
} as const satisfies Record<keyof MarginsChoice, Record<MarginStep, string>>;

export const padsOf = ({ top, right, bottom, left }: MarginsChoice): string =>
  [
    top && MARGIN_PADS.top[top],
    right && MARGIN_PADS.right[right],
    bottom && MARGIN_PADS.bottom[bottom],
    left && MARGIN_PADS.left[left],
  ]
    .filter(Boolean)
    .join(" ");

/** What a person chose for each side, in the pixels it takes in this theme. */
export const aroundOf = (room: PlotRoom, { top, right, bottom, left }: MarginsChoice) => {
  const taken = (step: MarginStep | null) => (step === null ? null : room.margins[step]);
  const around: Around<number> = {
    top: taken(top),
    right: taken(right),
    bottom: taken(bottom),
    left: taken(left),
  };
  return { ...around, inset: room.inset };
};

/** The color of each way a figure reads. */
export const FIGURE_TONES: Readonly<Record<FigureTone, string>> = {
  up: "text-trend-up",
  down: "text-trend-down",
  quiet: "text-muted-foreground",
  plain: "text-foreground",
};

const spanOf = ({ from, to }: ColumnGroup) => to - from + 1;

function Widths({ split, count }: { split: PlotSplit; count: number }) {
  return (
    <colgroup>
      <col className={split.names} />
      <col span={count} />
      {split.after === null ? null : <col className={split.after} />}
    </colgroup>
  );
}

/** In the place of what does not fit: a column that says nothing would look like a mistake. */
const UNTOLD = (
  <span aria-hidden="true" className="text-muted-foreground">
    ·
  </span>
);

const TABLE = "w-full table-fixed border-collapse";
const NAME_CELL = "truncate p-0 pl-card pr-1 text-left text-caption font-regular";

/** The columns someone chose, and what choosing others does. */
export interface PlotPicks {
  readonly chosen: ColumnGroup | null;
  /** What choosing one says to a screen reader, with its whole date or name. */
  readonly label: (full: string) => string;
  readonly run: (columns: ColumnGroup | null) => void;
  /** What the second click does, if there is something inside. */
  readonly open?: ((column: number) => void) | undefined;
}

interface Shared {
  readonly split: PlotSplit;
  readonly count: number;
  readonly groups: readonly ColumnGroup[];
  readonly heads: readonly PlotHead[];
  /** Where the middle of a group is, from 0 to 1 of the box: its figures arrive with the line. */
  readonly placeOf: (group: ColumnGroup) => number;
}

const same = (one: ColumnGroup | null, other: ColumnGroup) =>
  one !== null && one.from === other.from && one.to === other.to;

/** From one chosen before to this one, with the shift key; if not, this one, or none if it was it. */
function pickOf(picks: PlotPicks, group: ColumnGroup, extend: boolean): ColumnGroup | null {
  const { chosen } = picks;
  if (extend && chosen) {
    return { from: Math.min(chosen.from, group.from), to: Math.max(chosen.to, group.to) };
  }
  return same(chosen, group) ? null : group;
}

function Head({
  head,
  picks,
  group,
  year,
}: {
  head: PlotHead | undefined;
  /** Its year, if this is the one that says it. */
  year: string | undefined;
  picks: PlotPicks | undefined;
  group: ColumnGroup;
}) {
  if (!head) return null;
  const said = group.untold ? (
    UNTOLD
  ) : (
    <span aria-hidden="true" className={head.loose ? "flex justify-center" : undefined}>
      {year === undefined ? null : <span className="numeric block">{year}</span>}
      {head.over === undefined ? null : <span className="block">{head.over}</span>}
      <span
        className={
          head.now
            ? "numeric font-emphasis text-primary"
            : head.breaks
              ? ""
              : "numeric font-emphasis text-foreground/80"
        }
      >
        {head.text}
      </span>
      {head.under === undefined ? null : <span className="block">{head.under}</span>}
    </span>
  );
  if (!picks) {
    return (
      <>
        {said}
        <span className="sr-only">{head.full}</span>
      </>
    );
  }
  const { chosen } = picks;
  return (
    <button
      type="button"
      aria-pressed={chosen !== null && chosen.from <= group.from && group.to <= chosen.to}
      aria-label={picks.label(head.full)}
      onClick={(event) => picks.run(pickOf(picks, group, event.shiftKey))}
      className={`inline-block w-full cursor-pointer rounded-theme-small border-0 bg-transparent p-0 font-regular text-inherit text-caption hover:text-foreground max-md:min-h-touch ${head.breaks ? "break-words hyphens-auto [hyphenate-limit-chars:10_4_4]" : ""}`}
    >
      {said}
    </button>
  );
}

/** What goes before the dates: what the columns are, if somebody said it, and what they all share. */
export interface PlotCorner {
  readonly title: string;
  readonly text: string | null;
}

function Heads({
  heads,
  groups,
  placeOf,
  corner,
  end,
  picks,
}: Shared & {
  corner: PlotCorner | null;
  end: string | undefined;
  picks?: PlotPicks | undefined;
}) {
  const both = corner !== null && corner.title !== "" && corner.text !== null;
  const years = saidOnce(heads.map(({ text, year }) => (text === "" ? undefined : year)));
  const two =
    both ||
    heads.some(
      ({ over, under, year }) => over !== undefined || under !== undefined || year !== undefined,
    );
  const names = heads.some(({ breaks }) => breaks);
  return (
    <tr className={two ? "h-11" : "h-8"}>
      <td
        title={corner?.title || undefined}
        className={`${NAME_CELL} align-bottom pb-1.5 text-muted-foreground`}
      >
        {both ? <span className="block truncate">{corner.title}</span> : null}
        {both ? corner.text : corner?.title || corner?.text}
      </td>
      {groups.map((group, at) => {
        return (
          <th
            key={group.from}
            scope="col"
            colSpan={spanOf(group)}
            data-enter="column"
            data-enter-at={placeOf(group)}
            className={`pb-1.5 text-center align-bottom text-caption font-regular text-muted-foreground ${names ? "break-words hyphens-auto [hyphenate-limit-chars:10_4_4] px-1 pt-2" : "whitespace-nowrap p-0"}`}
          >
            <Head head={heads[at]} year={years[at]} group={group} picks={picks} />
          </th>
        );
      })}
      {end === undefined ? null : (
        <th
          scope="col"
          data-enter="column"
          data-enter-at={1}
          className="whitespace-nowrap p-0 pb-1.5 text-center align-bottom text-caption font-regular text-muted-foreground"
        >
          {end}
        </th>
      )}
    </tr>
  );
}

function RowName({ row }: { row: PlotRow }) {
  const { choose } = row;
  // A name is cut before what its figures are in: without it, they would be read as another thing.
  const said = (
    <span className="flex min-w-0 items-center">
      {row.swatch === undefined ? null : (
        <span aria-hidden="true" className={`mr-1.5 ${row.swatch}`} />
      )}
      <span className="truncate">{row.name}</span>
      {row.unit === undefined ? null : (
        <span className="shrink-0 whitespace-pre text-muted-foreground"> {row.unit}</span>
      )}
    </span>
  );
  if (!choose) {
    return (
      <th scope="row" title={row.name} className={`${NAME_CELL} text-muted-foreground`}>
        {said}
      </th>
    );
  }
  return (
    <th scope="row" className="p-0 pr-1 pl-[calc(var(--mx-card-padding)-var(--spacing)*1.5)]">
      <button
        type="button"
        aria-pressed={choose.chosen}
        aria-label={choose.label}
        title={row.name}
        onClick={choose.run}
        className="block w-full cursor-pointer truncate rounded-theme-small px-1.5 text-left text-caption font-regular text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-primary/10 aria-pressed:font-emphasis aria-pressed:text-primary max-md:min-h-touch"
      >
        {said}
      </button>
    </th>
  );
}

/** A measure after the differences of another one: some air tells whose they are. */
const startsMeasure = (rows: readonly PlotRow[], at: number) =>
  at > 0 && rows[at]?.swatch !== undefined && rows[at - 1]?.swatch === undefined;

function Rows({ rows, groups, placeOf }: Shared & { rows: readonly PlotRow[] }) {
  return rows.map((row, order) => (
    <tr
      key={row.key}
      data-plot-row={row.key}
      className={startsMeasure(rows, order) ? "h-9 *:pt-2" : row.strong ? "h-7" : "h-6"}
    >
      <RowName row={row} />
      {groups.map((group, at) => {
        const figure = row.figures[at];
        const tone = FIGURE_TONES[figure?.tone ?? (row.strong ? "plain" : "quiet")];
        return (
          <td
            key={group.from}
            colSpan={spanOf(group)}
            data-enter="column"
            data-enter-at={placeOf(group)}
            className={`numeric whitespace-nowrap p-0 text-center text-caption ${row.strong ? "font-emphasis" : ""} ${tone}`}
          >
            {group.untold ? (
              <>
                {UNTOLD}
                <span className="sr-only">{figure?.text}</span>
              </>
            ) : (
              figure?.text
            )}
          </td>
        );
      })}
      {row.end === undefined ? null : (
        <td
          data-enter="column"
          data-enter-at={1}
          className={`numeric whitespace-nowrap p-0 text-center text-caption ${row.strong ? "font-emphasis" : ""} ${FIGURE_TONES[row.end.tone ?? "plain"]}`}
        >
          {row.end.text}
        </td>
      )}
    </tr>
  ));
}

/** What is behind the columns, from the dates to the last figure: their lines and which is seen. */
function Behind({
  split,
  count,
  groups,
  shaded,
  ruled,
  lit,
  marked,
  chosen,
}: Pick<Shared, "split" | "count" | "groups"> & {
  shaded: (row: number) => boolean;
  /** A line between one column and the next. */
  ruled: boolean;
  lit: number | null;
  marked: ((row: number) => boolean) | undefined;
  chosen: ColumnGroup | null;
}) {
  return (
    <table aria-hidden="true" className={`${TABLE} pointer-events-none absolute inset-0 h-full`}>
      <Widths split={split} count={count} />
      <tbody>
        <tr>
          <td className="p-0" />
          {groups.map((group) => {
            const seen = lit !== null && group.from <= lit && lit <= group.to;
            const quiet = group.from === group.to && shaded(group.from);
            const picked = chosen !== null && chosen.from <= group.from && group.to <= chosen.to;
            const told = group.from === group.to && marked?.(group.from) === true;
            return (
              <td
                key={group.from}
                colSpan={spanOf(group)}
                data-lit={seen ? "" : undefined}
                data-chosen={picked ? "" : undefined}
                data-marked={told ? "" : undefined}
                className={`${ruled ? "border-l-(length:--mx-border-thin) border-border/60" : ""} p-0 ${seen || picked ? "bg-muted" : told ? "bg-primary/10" : quiet ? "bg-muted/50" : ""}`}
              />
            );
          })}
        </tr>
      </tbody>
    </table>
  );
}

const SIDES = ["right", "left"] as const;
const HEIGHTS = ["top", "middle", "bottom"] as const;
const LOW = ["bottom"] as const;
interface CardPlace {
  /** Beside the column, or in a corner of the plot if it does not fit beside it. */
  readonly beside: boolean;
  readonly side: (typeof SIDES)[number];
  readonly height: (typeof HEIGHTS)[number];
}
const CARD_GAP = 12;
const CARD_EDGE = 4;

/** Where the card covers the lines the least. */
export function cardPlace(
  point: ChartPoint,
  card: { readonly width: number; readonly height: number },
  plot: { readonly width: number; readonly height: number },
  heights: readonly CardPlace["height"][] = HEIGHTS,
): CardPlace {
  const lefts = { right: point.x + CARD_GAP, left: point.x - CARD_GAP - card.width };
  const tops = {
    top: CARD_EDGE,
    middle: (plot.height - card.height) / 2,
    bottom: plot.height - card.height - CARD_EDGE,
  };
  let best: (CardPlace & { readonly covered: number }) | null = null;
  for (const side of SIDES) {
    const left = lefts[side];
    if (left < 0 || left + card.width > plot.width) continue;
    for (const height of heights) {
      const top = tops[height];
      const covered = point.marks.filter(
        ({ x, y }) =>
          x > left - CARD_EDGE &&
          x < left + card.width + CARD_EDGE &&
          y > top - CARD_EDGE &&
          y < top + card.height + CARD_EDGE,
      ).length;
      if (!best || covered < best.covered) best = { beside: true, side, height, covered };
    }
  }
  if (best) return { beside: best.beside, side: best.side, height: best.height };
  return { beside: false, side: point.x > plot.width / 2 ? "left" : "right", height: "bottom" };
}

const CARD_HEIGHTS = {
  top: "top-1",
  middle: "top-1/2 -translate-y-1/2",
  bottom: "bottom-1",
} as const;
const CARD =
  "absolute z-10 w-max min-w-44 max-w-72 rounded-theme border-(length:--mx-border-thin) border-border-strong bg-card px-3 py-2.5 text-left text-caption text-card-foreground shadow-floating";

/** What is said of the column pointed at, beside it. */
function Card({
  split,
  count,
  point,
  low = false,
  children,
}: Pick<Shared, "split" | "count"> & {
  point: ChartPoint;
  /** Only at the bottom: over several drawings, what is above them is their figures. */
  low?: boolean;
  children: ReactNode;
}) {
  const card = useRef<HTMLDivElement>(null);
  const plot = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CardPlace | null>(null);
  useLayoutEffect(() => {
    if (!card.current || !plot.current) return;
    const { offsetWidth: width, offsetHeight: height } = card.current;
    const next = cardPlace(
      point,
      { width, height },
      { width: plot.current.clientWidth, height: plot.current.clientHeight },
      low ? LOW : HEIGHTS,
    );
    setPlace(next);
  }, [point, low]);
  const { beside = true, side = "right", height = "top" } = place ?? {};
  const box = (
    <div
      ref={card}
      data-plot-card=""
      className={`${CARD} ${CARD_HEIGHTS[height]} ${
        beside
          ? side === "right"
            ? "left-1/2 ml-3"
            : "right-1/2 mr-3"
          : side === "right"
            ? "right-1"
            : "left-1"
      } ${place ? "" : "invisible"}`}
    >
      {children}
    </div>
  );
  return (
    <div ref={plot} aria-hidden="true" className="pointer-events-none absolute inset-0">
      {beside ? (
        <table className={`${TABLE} h-full`}>
          <Widths split={split} count={count} />
          <tbody>
            <tr>
              <td className="p-0" colSpan={point.index + 1} />
              <td className="relative p-0">{box}</td>
              {point.index + 1 < count ? (
                <td className="p-0" colSpan={count - point.index - 1} />
              ) : null}
            </tr>
          </tbody>
        </table>
      ) : (
        box
      )}
    </div>
  );
}

/** One line of what the card says: a name and its figure. */
export interface CardLine {
  readonly key: string;
  readonly name: string;
  readonly text: string;
  readonly swatch?: string | undefined;
  readonly strong?: boolean | undefined;
  readonly tone?: FigureTone | undefined;
  /** How much it moved, beside its figure. The card says since when. */
  readonly moved?: string | undefined;
}

/** What is said of a column: its values and, under a line, what comes out of comparing them. */
export function PlotCard({
  title,
  lines,
  outcome,
  note,
}: {
  title: string;
  lines: readonly CardLine[];
  outcome: CardLine | null;
  note: string | null;
}) {
  const moves = lines.some(({ moved }) => moved !== undefined);
  const said = ({ key, name, text, swatch, strong, tone, moved }: CardLine) => (
    <div key={key} className="flex items-center gap-2">
      {swatch === undefined ? null : <span aria-hidden="true" className={swatch} />}
      <span className="min-w-0 truncate text-muted-foreground">{name}</span>
      <span
        className={`numeric ml-auto whitespace-nowrap pl-3 ${strong ? "font-strong" : ""} ${FIGURE_TONES[tone ?? (strong ? "plain" : "quiet")]}`}
      >
        {text}
      </span>
      {/* Every line keeps its room, so that the figures stay one under another. */}
      {moves ? (
        <span className="numeric min-w-12 whitespace-nowrap text-right text-muted-foreground">
          {moved}
        </span>
      ) : null}
    </div>
  );
  return (
    <div className="flex flex-col gap-1.5">
      <p className="m-0 font-strong">{title}</p>
      {lines.map(said)}
      {outcome || note ? (
        <div className="flex flex-col gap-1 border-t-(length:--mx-border-thin) pt-1.5">
          {outcome ? said(outcome) : null}
          {note ? <p className="m-0 text-muted-foreground">{note}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

/** The figures over a drawing or under it. Their dates are always said to a screen reader. */
function Figures({
  corner,
  end,
  dated,
  label,
  rows,
  under,
  apart = under,
  picks,
  ...shared
}: Shared & {
  corner: PlotCorner | null;
  end: string | undefined;
  picks?: PlotPicks | undefined;
  /** The dates are seen here. */
  dated: boolean;
  label: string;
  rows: readonly PlotRow[];
  under: boolean;
  /** A line tells them apart from what is over them. */
  apart?: boolean;
}) {
  // Only borders that collapse are drawn under the dates, and those leave no air of their own.
  const edge = dated
    ? `border-collapse ${under ? "mb-1.5" : ""}`
    : `border-separate border-spacing-0 ${rows.length === 0 ? "" : "py-1.5"}`;
  return (
    <table
      className={`relative w-full table-fixed ${edge} ${apart ? "border-t-(length:--mx-border-thin)" : ""}`}
    >
      <caption className="sr-only">{label}</caption>
      <Widths split={shared.split} count={shared.count} />
      <thead
        className={
          dated
            ? "border-b-(length:--mx-border-thin)"
            : picks
              ? // What is chosen with the keyboard has to be seen while it is.
                "sr-only focus-within:not-sr-only"
              : "sr-only"
        }
      >
        <Heads {...shared} corner={dated ? corner : null} end={end} picks={picks} />
      </thead>
      <tbody>
        <Rows {...shared} rows={rows} />
      </tbody>
    </table>
  );
}

export interface PlotChart {
  readonly onPoint: (point: ChartPoint | null) => void;
  /** Where the chart leaves how to point at a column from outside. */
  readonly pointing: RefObject<((index: number | null) => void) | null>;
}

/** How tall a drawing is when another one goes with it, in the space of the theme. */
const STRIP_HEIGHTS = { small: "h-16", medium: "h-24", large: "h-36" } as const;
export type StripHeight = keyof typeof STRIP_HEIGHTS;

/** One of the drawings that share their columns, with its figures (ADR 0361). */
export interface PlotStrip {
  readonly key: string;
  /** What its table is, for a screen reader. */
  readonly label: string;
  readonly above: readonly PlotRow[];
  readonly below: readonly PlotRow[];
  /** What it is, in the place of its figures when they are read on a scale. */
  readonly title?: ReactNode;
  /** Without it, it takes what the others leave: one of them has to. */
  readonly height?: StripHeight | undefined;
  readonly chart: (parts: PlotChart) => ReactNode;
}

type Pointer = PlotChart["pointing"];
const ignore = () => {};

/** How to point at a column in every drawing at once. */
function usePointers() {
  const known = useRef(new Map<string, Pointer>());
  return useMemo(
    () => ({
      of: (key: string): Pointer => {
        const found = known.current.get(key) ?? { current: null };
        known.current.set(key, found);
        return found;
      },
      point: (index: number | null) => {
        for (const { current } of known.current.values()) current?.(index);
      },
    }),
    [],
  );
}

export function PlotColumns({
  room,
  split,
  count,
  groups,
  heads,
  corner,
  end,
  place = "around",
  dated = true,
  ruled = true,
  strips,
  shaded,
  marked,
  card,
  picks,
}: {
  room: PlotRoom;
  split: PlotSplit;
  /** How many categories there are. */
  count: number;
  groups: readonly ColumnGroup[];
  heads: readonly PlotHead[];
  corner: PlotCorner | null;
  /** What goes after the last column is called, if its rows bring one (`PlotRow.end`). */
  end?: string | undefined;
  /** Where the figures go. The dates go with the first of them. */
  place?: TablePlace;
  /** `false`: the dates are only said to a screen reader. */
  dated?: boolean;
  /** `false`: without a line between the columns. */
  ruled?: boolean;
  /** The drawings, one under another. */
  strips: readonly PlotStrip[];
  shaded: (row: number) => boolean;
  /** The rows somebody asked to tell apart. */
  marked?: ((row: number) => boolean) | undefined;
  /** What is said of a category when it is pointed at; `null`, it is only marked. */
  card: ((row: number) => ReactNode) | null;
  /** What choosing one or more columns does, if they can be chosen. */
  picks?: PlotPicks | undefined;
}) {
  const [point, setPoint] = useState<ChartPoint | null>(null);
  const pointers = usePointers();
  const box = useRef<HTMLDivElement>(null);
  const entrance = useContext(EntranceContext);
  // Its columns are known once the box is measured: they were not there when the cell began.
  useLayoutEffect(() => {
    if (box.current) entrance?.late(box.current);
  }, [entrance]);
  const each = (room.width - split.start - split.end) / count;
  const shared: Shared = {
    split,
    count,
    groups,
    heads,
    placeOf: ({ from, to }) =>
      Math.round(((split.start + ((from + to + 1) / 2) * each) / room.width) * 1000) / 1000,
  };
  const columnAt = (event: MouseEvent<HTMLDivElement>) => {
    const at = event.clientX - event.currentTarget.getBoundingClientRect().left - split.start;
    return at < 0 ? null : Math.min(count - 1, Math.floor(at / each));
  };
  const over = (event: MouseEvent<HTMLDivElement>) => pointers.point(columnAt(event));
  /** From which column someone is dragging, and whether they already left it. */
  const drag = useRef<{ from: number; moved: boolean } | null>(null);
  const dragging = picks && {
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      const own = (event.target as Element).closest("button, [role=slider]");
      const from = own || event.button !== 0 ? null : columnAt(event);
      drag.current = from === null ? null : { from, moved: false };
    },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      const { current } = drag;
      const at = columnAt(event);
      // A finger that moves goes down the page.
      if (!current || at === null || event.pointerType === "touch") return;
      if (at === current.from && !current.moved) return;
      current.moved = true;
      picks.run({ from: Math.min(at, current.from), to: Math.max(at, current.from) });
    },
    onPointerUp: (event: PointerEvent<HTMLDivElement>) => {
      const { current } = drag;
      drag.current = null;
      if (!current || current.moved) return;
      const group = { from: current.from, to: current.from };
      picks.run(pickOf(picks, group, event.shiftKey));
    },
    onPointerCancel: () => {
      drag.current = null;
    },
    onDoubleClick: (event: MouseEvent<HTMLDivElement>) => {
      const at = columnAt(event);
      if (at !== null) picks.open?.(at);
    },
  };
  const pointed = point !== null;
  // With a finger nothing leaves the plot: touching anywhere else closes what it said.
  useEffect(() => {
    if (!pointed) return;
    const away = (event: globalThis.PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) pointers.point(null);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [pointed, pointers]);
  const seen = point && point.index < count ? point : null;
  // What is said of a column goes on the tallest drawing, and the lines of it tell where it fits.
  // With several, none has to be as tall as what is said: it goes over all of them.
  const several = strips.length > 1;
  const spoken = strips.find(({ height }) => height === undefined) ?? strips.at(-1);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the figures are read in the table; pointing only lights their column.
    <div
      ref={box}
      onMouseMove={over}
      onMouseLeave={() => pointers.point(null)}
      {...dragging}
      className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${picks ? "select-none" : ""}`}
    >
      <Behind
        split={split}
        count={count}
        groups={groups}
        shaded={shaded}
        ruled={ruled}
        lit={seen?.index ?? null}
        marked={marked}
        chosen={picks?.chosen ?? null}
      />
      {strips.map(({ key, label, above, below, title, height, chart }, order) => {
        const all = [...above, ...below];
        const first = order === 0;
        const own = { ...shared, corner, end, label };
        return (
          <Fragment key={key}>
            {title === undefined ? null : (
              <div
                className={`relative px-card pt-2 ${first ? "" : "border-t-(length:--mx-border-thin)"}`}
              >
                {title}
              </div>
            )}
            {place === "bottom" || title !== undefined ? null : (
              <Figures
                {...own}
                dated={dated && first}
                picks={first ? picks : undefined}
                rows={place === "top" ? all : above}
                under={false}
                apart={!first}
              />
            )}
            <div
              className={`relative flex flex-col ${height ? `${STRIP_HEIGHTS[height]} shrink-0` : `${several ? "min-h-32" : "min-h-44"} flex-1`}`}
            >
              {chart({
                onPoint: key === spoken?.key ? setPoint : ignore,
                pointing: pointers.of(key),
              })}
              {seen && card && !several && key === spoken?.key ? (
                <Card split={split} count={count} point={seen}>
                  {card(seen.index)}
                </Card>
              ) : null}
            </div>
            {title === undefined &&
            (place === "bottom" || (place === "around" && below.length > 0)) ? (
              <Figures
                {...own}
                dated={dated && first && place === "bottom"}
                picks={first && place === "bottom" ? picks : undefined}
                rows={place === "bottom" ? all : below}
                under
              />
            ) : null}
          </Fragment>
        );
      })}
      {seen && card && several ? (
        <Card split={split} count={count} point={seen} low>
          {card(seen.index)}
        </Card>
      ) : null}
    </div>
  );
}
