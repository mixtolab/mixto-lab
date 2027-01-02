/**
 * The ranking with one line per name (ADR 0366): its place, its name, its bar and its figures in
 * columns, so that they are read one under another. Over it, what it has found in them; between its
 * lines, where half of the total is. It says nothing of what the data is about.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { ACCENT_FILL } from "@mixto/widgets-kit/bar";
import { ACCENT_STROKE } from "@mixto/widgets-kit/choices";
import { canTotal, decimalsIn, toDecimals } from "@mixto/widgets-kit/columns";
import { periodNames } from "@mixto/widgets-kit/compared-name";
import { ComparisonNote, type ComparisonNoteProps } from "@mixto/widgets-kit/comparison-note";
import { listWriter } from "@mixto/widgets-kit/even";
import {
  type Contrast,
  type FigureTranslate,
  type Measure,
  measureOf,
  type SharedTranslate,
  summaryOf,
} from "@mixto/widgets-kit/figures";
import { Headline, saySummary } from "@mixto/widgets-kit/headline";
import { LookGlyph, LookSquare } from "@mixto/widgets-kit/look";
import { columnLabel } from "@mixto/widgets-kit/name";
import { lookOf } from "@mixto/widgets-kit/names";
import {
  comparisonFailed,
  comparisonPending,
  slotIndex,
  toNumber,
  type Writers,
} from "@mixto/widgets-kit/numbers";
import {
  type CardLine,
  FIGURE_TONES,
  type FigureTone,
  PLOT_NOTE,
  PlotCard,
  toneOf,
} from "@mixto/widgets-kit/plot-columns";
import { type Finding, Told } from "@mixto/widgets-kit/told";
import { useTranslations } from "next-intl";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { BarPlace, RankingOptions } from "./options";
import { byChange, type Entry, type Ranking, rankingOf } from "./ranked";

const COUNT: WidgetColumn = { name: "", type: "integer", role: null };

/**
 * One grid for every line: the place, how much it moved, the name, the bar and the figures. A column
 * nobody asked for takes no room. In a narrow cell the bar goes behind the name.
 */
const GRID = "relative grid text-body";
/** The column of the bar keeps room of its own only where the bar goes beside the name. */
const OWN_ROOM =
  "grid-cols-[auto_auto_fit-content(--spacing(60))_minmax(--spacing(16),1fr)_auto_auto_auto_auto_auto]";
const NO_ROOM = "grid-cols-[auto_auto_fit-content(--spacing(60))_1fr_auto_auto_auto_auto_auto]";
const COLUMNS: Readonly<Record<BarPlace, string>> = {
  auto: `${NO_ROOM} @cell-xl:grid-cols-[auto_auto_fit-content(--spacing(60))_minmax(--spacing(16),1fr)_auto_auto_auto_auto_auto]`,
  beside: OWN_ROOM,
  behind: NO_ROOM,
  none: NO_ROOM,
};
/** That room, in the line that is measured. */
const BAR_ROOM: Readonly<Record<BarPlace, string>> = {
  auto: "hidden min-w-16 @cell-xl:block",
  beside: "min-w-16",
  behind: "hidden",
  none: "hidden",
};
const LINE = "relative col-span-full grid grid-cols-subgrid items-center px-card";
const NAME: Readonly<Record<BarPlace, string>> = {
  auto: "col-start-3 col-end-5 @cell-xl:col-end-4",
  beside: "col-start-3 col-end-4",
  behind: "col-start-3 col-end-5",
  none: "col-start-3 col-end-5",
};
/** Its room at the start: apart from its place, and inside the bar when it goes over it. */
const INSET: Readonly<Record<BarPlace, { readonly placed: string; readonly alone: string }>> = {
  auto: { placed: "pl-3.5 @cell-xl:pl-2.5", alone: "pl-3.5 @cell-xl:pl-0" },
  beside: { placed: "pl-2.5", alone: "pl-0" },
  behind: { placed: "pl-3.5", alone: "pl-3.5" },
  none: { placed: "pl-2.5", alone: "pl-0" },
};
const BAR: Readonly<Record<BarPlace, string>> = {
  auto: "col-start-3 col-end-5 self-stretch py-0.5 pr-1 pl-1.5 @cell-xl:col-start-4 @cell-xl:h-5 @cell-xl:self-center @cell-xl:p-0",
  beside: "col-start-4 col-end-5 h-5",
  behind: "col-start-3 col-end-5 self-stretch py-0.5 pr-1 pl-1.5",
  none: "hidden",
};
/** With the name over its figures, the bar goes behind it from edge to edge. */
const BAR_BELOW = "col-start-3 col-end-10 self-stretch py-0.5 pl-1.5";
/** How strong each bar is: behind a name it has to let it be read. */
const STRENGTH: Readonly<Record<BarPlace, { readonly strong: string; readonly soft: string }>> = {
  auto: {
    strong: "opacity-35 @cell-xl:opacity-100",
    soft: "opacity-15 @cell-xl:opacity-35",
  },
  beside: { strong: "opacity-100", soft: "opacity-35" },
  behind: { strong: "opacity-35", soft: "opacity-15" },
  none: { strong: "", soft: "" },
};
/** The marks of a bar go only beside the name: behind it, they would cross out its letters. */
const OVER: Readonly<Record<BarPlace, string>> = {
  auto: "hidden @cell-xl:block",
  beside: "",
  behind: "hidden",
  none: "hidden",
};
const WRITTEN = "numeric whitespace-nowrap p-0 pl-5 text-right";
const FIGURE = `${WRITTEN} row-start-1`;
/** The name of a column goes in several lines before it takes the room of the names. */
const HEAD = "row-start-1 min-w-min p-0 pl-5 text-right";
/**
 * In a narrow cell the change goes under the value when beside it the names would be left without room
 * and would break in the middle of a word. Until the cell is seen, by how long its figures are.
 */
const LONG = 14;
/** How many of the longest texts are measured: with other letters, the one with more may be narrower. */
const TRIED = 3;
const PLACED = {
  beside: {
    figure: FIGURE,
    value: "",
    change: `${FIGURE} col-start-7`,
    changeHead: `${HEAD} col-start-7`,
    all: "row-start-1",
  },
  under: {
    figure: FIGURE,
    value: "self-end",
    change: `${WRITTEN} col-start-5 row-start-2 self-start text-caption`,
    changeHead: `${HEAD} col-start-3 col-end-5`,
    all: "row-start-1 row-end-3",
  },
  /** Until the cell is seen: under the value, and beside it where there is usually room. */
  unseen: {
    figure: FIGURE,
    value: "self-end @cell-xl:self-center",
    change: `${WRITTEN} col-start-5 row-start-2 self-start @max-cell-xl:text-caption @cell-xl:col-start-7 @cell-xl:row-start-1 @cell-xl:self-center`,
    changeHead: `${HEAD} col-start-3 col-end-5 @cell-xl:col-start-7 @cell-xl:col-end-8`,
    all: "row-start-1 row-end-3 @cell-xl:row-end-2",
  },
  /** The name alone in the first line, and every figure in the second. */
  below: {
    figure: `${WRITTEN} row-start-2`,
    value: "",
    change: `${WRITTEN} col-start-7 row-start-2`,
    changeHead: `${HEAD} col-start-7`,
    all: "row-start-1",
  },
  /** The same, with a line for each figure. */
  stacked: {
    figure: `${WRITTEN} row-start-2`,
    value: "",
    change: `${WRITTEN} col-start-5 row-start-3`,
    changeHead: "col-start-5 row-start-2 min-w-min p-0 pl-5 text-right",
    all: "row-start-1",
  },
} as const;
/** What only goes when there is room for it. */
const ROOMY = "hidden @cell-lg:block";
const ROOMIER = "hidden @cell-xl:block";
const NARROW_GONE = "@max-cell-lg:hidden";
const HEIGHTS = { normal: "min-h-9", tight: "min-h-7" } as const;
const SORT =
  "cursor-pointer rounded-theme-small border-0 bg-transparent p-0 text-right hover:text-foreground aria-pressed:font-emphasis aria-pressed:text-foreground max-md:min-h-touch";

/**
 * The lines go from edge to edge of the cell. It cuts nothing: what is said of a line can come out of a
 * short list.
 */
const TO_THE_EDGE = "in-data-mx-cell:-mx-card in-data-mx-cell:-mb-card";

const longestOf = (texts: readonly string[]): readonly string[] =>
  [...new Set(texts)].toSorted((one, other) => other.length - one.length).slice(0, TRIED);

/** After the name of the column that orders the lines. */
const ARROW = "\u00a0↓";

/** The words of a text. The arrow of the order never goes alone in a line. */
const wordsOf = (text: string): string[] => text.split(/[^\S\u00a0]+/);

/** Texts one over the other, which take as much as the widest. They are drawn, and nobody hears them. */
function Widest({
  texts,
  className,
  part,
  heads = [],
}: {
  texts: readonly string[];
  className: string;
  part?: "value" | "change";
  /** What its column is called: no word of it is broken either. */
  heads?: readonly string[];
}) {
  return (
    <span data-part={part} className={`grid ${className}`}>
      {longestOf(heads.flatMap(wordsOf)).map((text) => (
        <i
          key={text}
          data-head=""
          data-text={text}
          className="justify-self-end text-caption font-emphasis not-italic before:content-[attr(data-text)]"
        />
      ))}
      {longestOf(texts).map((text) => (
        <i key={text} data-text={text} className="not-italic before:content-[attr(data-text)]" />
      ))}
    </span>
  );
}

/**
 * How a line is laid out so as not to break a word, in this order: the change beside the value, under
 * it, then the figures below the name, which has the whole line for itself, and each one in its own.
 */
type Room = Exclude<keyof typeof PLACED, "unseen">;

/**
 * How much room a line has: `null`, until it is seen. What it would take is drawn out of sight with
 * the letter of the theme, and does not depend on how the lines are, so looking at it never moves it.
 */
const HEAD_APART = 20;
function useRoom() {
  const line = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Room | null>(null);
  useLayoutEffect(() => {
    const needed = line.current;
    const cell = needed?.parentElement;
    if (!needed || !cell) return;
    const wide = (part: string) =>
      needed.querySelector<HTMLElement>(`[data-part="${part}"]`)?.offsetWidth ?? 0;
    const measure = () => {
      const left = cell.clientWidth - needed.offsetWidth;
      const [name, value, change] = [wide("name") + wide("bar"), wide("value"), wide("change")];
      const heads = [...needed.querySelectorAll<HTMLElement>('[data-part="change"] [data-head]')];
      const head = HEAD_APART + Math.max(0, ...heads.map((one) => one.offsetWidth));
      // One under the other, only what is wider of the two takes room, and the head of the change goes
      // over the names.
      const under = left + Math.min(value, change) - Math.max(0, head - name);
      // The name over its figures, with the bar behind it: neither takes room from the other.
      const below = left + Math.min(name, wide("figures"));
      setRoom(left >= 0 ? "beside" : under >= 0 ? "under" : below >= 0 ? "below" : "stacked");
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(needed);
    observer.observe(cell);
    return () => observer.disconnect();
  }, []);
  return { line, room };
}

type Lit = "half" | "below" | "mover" | "highest" | "lowest";

/** Where each value goes in the bars, from 0 to 100, with zero always in sight. */
function scaleOf(values: readonly (number | null)[]): (value: number) => number {
  const known = values.filter((value) => value !== null);
  const [low, high] = [Math.min(0, ...known), Math.max(0, ...known)];
  const span = high - low;
  return (value) => (span > 0 ? Math.round(((value - low) / span) * 10_000) / 100 : 0);
}

/** Its bar from zero, a mark where it was before and, with values under zero, where zero is. */
function LineBar({
  entry,
  at,
  signed,
  fill,
  strength,
  base,
  over,
}: {
  entry: Entry;
  at: (value: number) => number;
  signed: boolean;
  fill: string;
  strength: string;
  /** Whether where it was before is marked. */
  base: boolean;
  /** The class of what would go over the letters of a name. */
  over: string;
}) {
  const zero = at(0);
  const end = entry.value === null ? zero : at(entry.value);
  return (
    <svg
      aria-hidden="true"
      data-share={Math.round(Math.abs(end - zero) * 10) / 10}
      viewBox="0 0 100 10"
      preserveAspectRatio="none"
      className="block size-full overflow-visible"
    >
      {signed ? (
        <path
          fill="none"
          vectorEffect="non-scaling-stroke"
          d={`M${zero} -3V13`}
          className={`stroke-border-strong stroke-(length:--mx-border-thin) ${over}`}
        />
      ) : null}
      {end === zero ? null : (
        <path
          data-enter="bar"
          vectorEffect="non-scaling-stroke"
          strokeLinejoin="round"
          d={`M${zero} 1H${end}V9H${zero}z`}
          className={`stroke-(length:--mx-radius-small) ${fill} ${strength}`}
        />
      )}
      {!base || entry.base === null ? null : (
        <g className={over}>
          <path
            fill="none"
            vectorEffect="non-scaling-stroke"
            d={`M${at(entry.base)} -1V11`}
            className="stroke-card stroke-(length:--spacing)"
          />
          <path
            fill="none"
            vectorEffect="non-scaling-stroke"
            d={`M${at(entry.base)} -1V11`}
            className="stroke-chart-guide stroke-(length:--mx-stroke-spark)"
          />
        </g>
      )}
    </svg>
  );
}

export function Lines({
  main,
  chosen,
  contrast,
  write,
}: {
  main: WidgetResult;
  chosen: RankingOptions;
  contrast: Contrast | null;
  write: Writers;
}) {
  const t = useTranslations("widgets.rankingList");
  const f = useTranslations("widgets.figures");
  const shared = useTranslations("widgets.shared");
  const [sort, setSort] = useState<"value" | "change">("value");
  const [lit, setLit] = useState<Lit | null>(null);
  const [all, setAll] = useState(false);
  const [pointed, setPointed] = useState<number | null>(null);

  const own = measureOf(main, "value", 0);
  const ranking = rankingOf(main, own, contrast);
  const { entries, half, total, parts } = ranking;
  const compares = contrast !== null;
  const pending = comparisonPending(main) && contrast?.key === "comparison";
  const goodWhen = pending && !chosen.judgeOpenPeriod ? "neither" : chosen.goodWhen;
  const say = sayerOf({ main, own, contrast, chosen, goodWhen, write, shared });

  const ordered = sort === "change" && compares ? byChange(entries, say.sizeOf) : entries;
  const marked = (entry: Entry): boolean =>
    lit === "half"
      ? entry.place <= half
      : lit === "below"
        ? (entry.value ?? 0) < 0
        : lit !== null && ranking[lit] === entry;
  // What is asked to be told apart is always there to be seen.
  const beyond = lit !== null && ordered.slice(chosen.limit).some(marked);
  const shown = all || beyond ? ordered : ordered.slice(0, chosen.limit);
  const hidden = ordered.slice(shown.length);
  const others = ranking.count - shown.length;

  const withBar = chosen.barPlace !== "none";
  const marksBase = chosen.showBase && contrast !== null && withBar && chosen.barPlace !== "behind";
  const drawn = shown.flatMap(({ value, base }) => (marksBase ? [value, base] : [value]));
  const at = scaleOf(drawn);
  const signed = drawn.some((value) => (value ?? 0) < 0);
  /** The ones that matter: half of the total, those under zero or, without either, the first. */
  const matters = (entry: Entry) =>
    half > 0 ? entry.place <= half : ranking.below > 0 ? (entry.value ?? 0) < 0 : entry.place === 1;
  const isStrong = (entry: Entry) =>
    lit !== null
      ? marked(entry)
      : chosen.strongBars === "all" || (chosen.strongBars === "main" && matters(entry));

  const percent = compares && chosen.differences !== "none";
  const both = compares && chosen.differences === "both";
  const share = chosen.showShare && parts;
  const detail = detailOf(main, chosen, write);
  const count = write.of(COUNT);
  const labelAt = slotIndex(main, "label");
  const groupAt = slotIndex(main, "group");
  const name = write.of(main.columns[labelAt]);
  const nameOf = (entry: Entry) => name(main.rows[entry.at]?.[labelAt]);
  const measure = columnLabel(own.column, shared("value"));
  const against = contrast ? shared("versus", { value: contrast.name }) : "";
  const height = HEIGHTS[chosen.rowHeight];
  const written = shown.map(({ at: row }) => {
    const change = percent ? say.change(own.values[row], contrast?.values[row]) : null;
    return {
      value: say.value(own.values[row]),
      change: change?.main ?? "",
      other: change?.other ?? "",
    };
  });
  const longest = Math.max(...written.map(({ value, change }) => value.length + change.length));
  const { line, room } = useRoom();
  const fits = room === null ? longest <= LONG : room === "beside";
  const below = room === "below" || room === "stacked";
  const placed = PLACED[below ? room : fits || !percent ? "beside" : (room ?? "unseen")];
  const barPlace = below && withBar ? "behind" : chosen.barPlace;
  const moves = chosen.showPosition && chosen.showMoved && entries.some(({ moved }) => moved);
  const named = `${below ? "col-start-3 col-end-10" : NAME[barPlace]} ${INSET[barPlace][chosen.showPosition ? "placed" : "alone"]} ${placed.all}`;

  const mark = (entry: Entry): ReactNode => {
    const row = main.rows[entry.at] ?? [];
    if (groupAt >= 0) {
      const group = write.of(main.columns[groupAt])(row[groupAt]);
      return <LookSquare names={chosen.names} value={row[groupAt]} name={group} />;
    }
    const value = row[labelAt];
    return lookOf(chosen.names, value) ? (
      <LookGlyph names={chosen.names} value={value} name={name(value)} />
    ) : null;
  };

  const head = (key: "value" | "change", long: string, short = long) =>
    percent ? (
      <button
        type="button"
        aria-pressed={sort === key}
        aria-label={t("sortBy", { name: long })}
        onClick={() => setSort(key)}
        className={SORT}
      >
        {short === long ? (
          long
        ) : (
          <>
            <span className="@cell-xl:hidden">{short}</span>
            <span className="hidden @cell-xl:inline">{long}</span>
          </>
        )}
        {sort === key ? ARROW : ""}
      </button>
    ) : (
      long
    );

  /** The figures of several lines as one: those that are not seen, or all of them. */
  const together = (rows: readonly number[]) => {
    const only = <T extends Measure>(one: T): T => ({
      ...one,
      values: one.values.map((value, row) => (rows.includes(row) ? value : null)),
    });
    return canTotal(own.column) ? summaryOf(only(own), contrast && only(contrast), "total") : null;
  };
  const summed = (rows: readonly number[], toned: boolean) => {
    const all = together(rows);
    const size = toNumber(all?.value);
    const said = all?.pair ? say.change(all.pair.value, all.pair.base) : null;
    const tone = FIGURE_TONES[toned && said ? said.tone : "quiet"];
    return (
      <>
        <td className={`${placed.figure} ${placed.value} col-start-5`}>
          {size === null ? null : say.value(all?.value)}
        </td>
        {detail ? <td className={`${ROOMY} col-start-6 row-start-1`} /> : null}
        {percent ? <td className={`${placed.change} ${tone}`}>{said?.main}</td> : null}
        {both ? (
          <td className={`${placed.figure} ${ROOMIER} ${tone} col-start-8`}>{said?.other}</td>
        ) : null}
        {share ? (
          <td className={`${placed.figure} ${ROOMY} col-start-9 text-muted-foreground`}>
            {size === null || total === null ? null : write.share(size / total)}
          </td>
        ) : null}
      </>
    );
  };
  const rest = main.restRow;
  const unseen = [...hidden.map((entry) => entry.at), ...(rest === null ? [] : [rest])];
  const closes = chosen.showTotal && total !== null;
  const every = total === null ? null : summaryOf(own, contrast, "total");
  const closing =
    closes && percent && every?.pair ? say.change(every.pair.value, every.pair.base) : null;
  const whole = every === null ? "" : say.value(every.value);

  return (
    <div className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${TO_THE_EDGE}`}>
      {chosen.showSummary ? (
        <Summary
          main={main}
          own={own}
          contrast={contrast}
          ranking={ranking}
          say={say}
          nameOf={nameOf}
          measure={measure}
          lit={lit}
          onLit={(key) => setLit(lit === key ? null : key)}
          chosen={chosen}
          goodWhen={goodWhen}
          write={write}
        />
      ) : null}
      {comparisonFailed(main) ? (
        <ComparisonNote
          result={main}
          write={write}
          t={shared as ComparisonNoteProps["t"]}
          className="px-card pb-2"
        />
      ) : pending ? (
        <p className={`${PLOT_NOTE} px-card pb-2`}>{f("open")}</p>
      ) : null}
      {(chosen.showSummary || closes) && every?.partial && every.pair ? (
        <p className={`${PLOT_NOTE} px-card pb-2`}>
          {f("partial", { value: say.value(every.pair.value), base: say.value(every.pair.base) })}
        </p>
      ) : null}
      <div className="@container min-w-0 pb-1.5">
        <div aria-hidden="true" className="invisible absolute inset-x-0 h-0 overflow-hidden">
          <div ref={line} className="flex w-max px-card text-body">
            {chosen.showPosition ? <i className="min-w-5" /> : null}
            {moves ? <i className="min-w-6" /> : null}
            <span
              data-part="name"
              className={`flex gap-2 pr-3 ${INSET[chosen.barPlace][chosen.showPosition ? "placed" : "alone"]}`}
            >
              {shown.some((entry) => mark(entry) !== null) ? <i className="w-4" /> : null}
              <Widest texts={shown.flatMap((entry) => nameOf(entry).split(/\s+/))} className="" />
            </span>
            <i data-part="bar" className={BAR_ROOM[chosen.barPlace]} />
            <span data-part="figures" className="flex">
              <Widest
                part="value"
                texts={[...written.map(({ value }) => value), ...(closes ? [whole] : [])]}
                heads={[`${measure}${percent ? ARROW : ""}`]}
                className={`${WRITTEN} font-emphasis`}
              />
              {percent ? (
                <Widest
                  part="change"
                  texts={[...written.map(({ change }) => change), closing?.main ?? ""]}
                  heads={[`${t("change")}${ARROW}`]}
                  className={WRITTEN}
                />
              ) : null}
              {detail ? (
                <Widest
                  texts={shown.map(({ at: row }) => detail.text(row))}
                  heads={[detail.name]}
                  className={`${WRITTEN} ${NARROW_GONE}`}
                />
              ) : null}
              {both ? (
                <Widest
                  texts={[...written.map(({ other }) => other), closing?.other ?? ""]}
                  heads={[f("difference")]}
                  className={`${WRITTEN} hidden @cell-xl:grid`}
                />
              ) : null}
              {share ? (
                <Widest
                  heads={[f("share")]}
                  texts={[
                    ...shown.map(({ value }) =>
                      total === null ? "" : write.share((value ?? 0) / total),
                    ),
                    closes ? write.share(1) : "",
                  ]}
                  className={`${WRITTEN} ${NARROW_GONE}`}
                />
              ) : null}
            </span>
          </div>
        </div>
        <table
          aria-label={t("label")}
          className={`${GRID} ${COLUMNS[barPlace]}`}
          onPointerLeave={() => setPointed(null)}
        >
          <thead className="contents text-caption text-muted-foreground">
            <tr
              className={`${LINE} min-h-7 border-b-(length:--mx-border-thin) [&>th]:font-regular`}
            >
              {chosen.showPosition ? (
                <th scope="col" className={`col-start-1 p-0 ${placed.all}`}>
                  <span className="sr-only">{t("place")}</span>
                </th>
              ) : null}
              {moves ? (
                <th scope="col" className={`col-start-2 p-0 ${placed.all}`}>
                  <span className="sr-only">{t("moved")}</span>
                </th>
              ) : null}
              <th scope="col" className={`py-0 pr-0 ${named}`}>
                <span className="sr-only">{columnLabel(main.columns[labelAt], t("name"))}</span>
              </th>
              {contrast && marksBase && !below ? (
                <td
                  aria-hidden="true"
                  className={`col-start-4 row-start-1 items-center gap-1.5 p-0 ${chosen.barPlace === "auto" ? "hidden @cell-xl:flex" : "flex"}`}
                >
                  <span className="h-3 w-0.5 shrink-0 rounded-theme bg-chart-guide" />
                  <span className="min-w-0 truncate">{contrast.lead}</span>
                </td>
              ) : null}
              <th
                scope="col"
                aria-sort={percent && sort === "value" ? "descending" : undefined}
                className={`${HEAD} col-start-5`}
              >
                {head("value", measure)}
              </th>
              {detail ? (
                <th scope="col" className={`${HEAD} ${ROOMY} col-start-6`}>
                  {detail.name}
                </th>
              ) : null}
              {percent ? (
                <th
                  scope="col"
                  aria-sort={sort === "change" ? "descending" : undefined}
                  className={placed.changeHead}
                >
                  {head("change", against, t("change"))}
                </th>
              ) : null}
              {both ? (
                <th scope="col" className={`${HEAD} ${ROOMIER} col-start-8`}>
                  {f("difference")}
                </th>
              ) : null}
              {share ? (
                <th scope="col" className={`${HEAD} ${ROOMY} col-start-9`}>
                  {f("share")}
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody className="contents">
            {shown.map((entry, index) => {
              const change = say.change(own.values[entry.at], contrast?.values[entry.at]);
              const tone = FIGURE_TONES[change.tone];
              const closing =
                chosen.showHalf &&
                sort === "value" &&
                entry.place === half &&
                index < shown.length - 1;
              const moved = entry.moved ?? 0;
              return (
                <Fragmented key={entry.at} closing={closing ? t("half") : null}>
                  <tr
                    data-enter="row"
                    data-lit={lit !== null && marked(entry) ? "" : undefined}
                    onPointerEnter={() => setPointed(entry.at)}
                    onPointerDown={() => setPointed(entry.at)}
                    className={`${LINE} ${height} hover:bg-muted/60 data-lit:bg-primary/10`}
                  >
                    {chosen.showPosition ? (
                      <td
                        className={`numeric col-start-1 min-w-5 p-0 text-right text-caption text-muted-foreground ${placed.all}`}
                      >
                        {count(entry.place)}
                      </td>
                    ) : null}
                    {moves ? (
                      <td
                        className={`numeric col-start-2 min-w-6 whitespace-nowrap p-0 pl-1.5 text-caption text-muted-foreground ${placed.all}`}
                      >
                        {moved === 0 ? null : (
                          <>
                            <span aria-hidden="true">
                              {moved > 0 ? "↑" : "↓"}
                              {count(Math.abs(moved))}
                            </span>
                            <span className="sr-only">
                              {t(moved > 0 ? "wentUp" : "wentDown", { count: Math.abs(moved) })}
                            </span>
                          </>
                        )}
                      </td>
                    ) : null}
                    <th
                      scope="row"
                      className={`relative z-1 flex ${room === null || room === "stacked" ? "min-w-0" : "min-w-min"} items-center gap-2 py-1 text-left font-regular ${below ? "pr-0" : "pr-3"} ${named}`}
                    >
                      {mark(entry)}
                      <span className="min-w-0 break-words">{nameOf(entry)}</span>
                    </th>
                    {withBar ? (
                      <td
                        aria-hidden="true"
                        className={`min-w-0 p-0 ${placed.all} ${below ? BAR_BELOW : BAR[barPlace]}`}
                      >
                        <LineBar
                          entry={entry}
                          at={at}
                          signed={signed}
                          fill={`${ACCENT_FILL[chosen.accent]} ${ACCENT_STROKE[chosen.accent]}`}
                          strength={STRENGTH[barPlace][isStrong(entry) ? "strong" : "soft"]}
                          base={marksBase}
                          over={OVER[barPlace]}
                        />
                      </td>
                    ) : null}
                    <td className={`${placed.figure} ${placed.value} col-start-5 font-emphasis`}>
                      {say.value(own.values[entry.at])}
                    </td>
                    {detail ? (
                      <td className={`${placed.figure} ${ROOMY} col-start-6 text-muted-foreground`}>
                        {detail.text(entry.at)}
                      </td>
                    ) : null}
                    {percent ? (
                      <td className={`${placed.change} ${tone}`}>
                        {change.main}
                        {change.word === null ? null : (
                          <span className="sr-only"> {change.word}</span>
                        )}
                      </td>
                    ) : null}
                    {both ? (
                      <td className={`${placed.figure} ${ROOMIER} ${tone} col-start-8`}>
                        {change.other}
                      </td>
                    ) : null}
                    {share ? (
                      <td className={`${placed.figure} ${ROOMY} col-start-9 text-muted-foreground`}>
                        {total === null ? null : write.share((entry.value ?? 0) / total)}
                      </td>
                    ) : null}
                    {chosen.showCard && pointed === entry.at ? (
                      <td
                        aria-hidden="true"
                        data-ranking-card=""
                        className={`pointer-events-none absolute z-10 min-w-44 max-w-72 @max-cell-lg:right-card @cell-lg:left-1/4 @cell-lg:w-max rounded-theme border-(length:--mx-border-thin) border-border-strong bg-card px-3 py-2.5 text-left text-caption text-card-foreground shadow-floating ${index * 2 < shown.length ? "top-full" : "bottom-full"}`}
                      >
                        {cardOf(entry)}
                      </td>
                    ) : null}
                  </tr>
                </Fragmented>
              );
            })}
          </tbody>
          {others > 0 || rest !== null || closes ? (
            <tfoot className="contents">
              {others > 0 || rest !== null ? (
                <tr data-rest="" className={`${LINE} ${height} text-muted-foreground`}>
                  <th
                    scope="row"
                    className={`flex flex-wrap gap-x-2 py-0 pr-0 text-left font-regular ${named}`}
                  >
                    {others > 0
                      ? t("others", { text: count(others) })
                      : name(main.rows[rest ?? 0]?.[labelAt])}
                    {hidden.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => setAll(true)}
                        className="cursor-pointer rounded-theme-small border-0 bg-transparent p-0 font-emphasis text-primary hover:underline max-md:min-h-touch"
                      >
                        {t("seeAll")}
                      </button>
                    ) : null}
                  </th>
                  {summed(unseen, false)}
                </tr>
              ) : null}
              {closes ? (
                <tr
                  data-total=""
                  className={`${LINE} ${height} mt-1 border-t-(length:--mx-border-thin) font-emphasis`}
                >
                  <th
                    scope="row"
                    className={`pr-0 pb-0 text-left font-emphasis ${below ? "pt-1" : "pt-0"} ${named}`}
                  >
                    {t("total")}
                  </th>
                  {summed(
                    main.rows.map((_, row) => row),
                    true,
                  )}
                </tr>
              ) : null}
            </tfoot>
          ) : null}
        </table>
      </div>
      {all && ordered.length > chosen.limit ? (
        <button
          type="button"
          onClick={() => setAll(false)}
          className="cursor-pointer self-start border-0 bg-transparent px-card py-2 text-body font-emphasis text-primary hover:underline max-md:min-h-touch"
        >
          {t("seeFewer")}
        </button>
      ) : null}
    </div>
  );

  function cardOf(entry: Entry): ReactNode {
    const [value, base] = [own.values[entry.at], contrast?.values[entry.at]];
    const change = say.change(value, base);
    const over = entries[entry.place - 2];
    const gap =
      ranking.order === null || !over || entry.value === null || over.value === null
        ? null
        : Math.abs(over.value - entry.value);
    const lines: CardLine[] = [
      { key: "value", name: measure, text: say.value(value), strong: true },
      ...(detail ? [{ key: "detail", name: detail.name, text: detail.text(entry.at) }] : []),
      ...(contrast ? [{ key: "base", name: contrast.lead, text: say.value(base) }] : []),
      ...(change.both === null
        ? []
        : [
            {
              key: "change",
              name: t("change"),
              text: change.both,
              tone: change.tone,
              strong: true,
            },
          ]),
      ...(parts && total !== null
        ? [{ key: "share", name: f("share"), text: write.share((entry.value ?? 0) / total) }]
        : []),
      ...(parts && entry.reached !== null && entry.place > 1
        ? [
            {
              key: "reached",
              name: t("upTo", { place: count(entry.place) }),
              text: write.share(entry.reached),
            },
          ]
        : []),
    ];
    return (
      <PlotCard
        title={nameOf(entry)}
        lines={lines}
        outcome={null}
        note={
          gap && over
            ? t(ranking.order === "down" ? "lessThan" : "moreThan", {
                amount: say.value(gap),
                name: nameOf(over),
              })
            : null
        }
      />
    );
  }
}

/** A line and, under the last one that makes half of the total, the line that says so. */
function Fragmented({ closing, children }: { closing: string | null; children: ReactNode }) {
  return (
    <>
      {children}
      {closing === null ? null : (
        <tr
          data-half=""
          data-enter="row"
          className="col-span-full flex min-h-5 items-center px-card"
        >
          <td
            colSpan={9}
            className="flex min-w-0 flex-1 items-center gap-2 p-0 text-caption text-foreground before:flex-1 before:border-t-(length:--mx-border-thin) before:border-dashed before:border-muted-foreground after:w-6 after:border-t-(length:--mx-border-thin) after:border-dashed after:border-muted-foreground"
          >
            {closing}
          </td>
        </tr>
      )}
    </>
  );
}

interface Said {
  /** The change in the first of its columns. */
  readonly main: string;
  /** The amount, in its own column beside the percentage. */
  readonly other: string | null;
  /** The two of them, for the card. */
  readonly both: string | null;
  readonly tone: FigureTone;
  /** Whether it is better or worse, for whoever does not see its color. */
  readonly word: string | null;
}
interface Sayer {
  readonly value: (value: unknown) => string;
  readonly signed: (value: unknown) => string;
  readonly change: (value: unknown, base: unknown) => Said;
  /** By what it is sorted when it is sorted by its change: that which is written. */
  readonly sizeOf: (entry: Entry) => number | null;
  readonly toneOf: (amount: number | null) => FigureTone;
}

/** How each value and each change is written, all of them the same way. */
function sayerOf({
  own,
  contrast,
  chosen,
  goodWhen,
  write,
  shared,
}: {
  main: WidgetResult;
  own: Measure;
  contrast: Contrast | null;
  chosen: RankingOptions;
  goodWhen: RankingOptions["goodWhen"];
  write: Writers;
  shared: SharedTranslate;
}): Sayer {
  const amountIn = (one: unknown, base: unknown): number | null => {
    const [now, before] = [toNumber(one), toNumber(base)];
    return now === null || before === null
      ? null
      : toDecimals(now - before, decimalsIn([one, base]));
  };
  const {
    form,
    value,
    difference: signed,
  } = listWriter(
    write,
    own.column,
    chosen,
    [...own.values, ...(contrast?.values ?? [])],
    contrast ? own.values.map((one, at) => amountIn(one, contrast.values[at])) : [],
    chosen.signed,
  );
  const changeOf = (one: unknown, base: unknown) =>
    write.change(own.column, form, one, base, contrast?.column, chosen.changeDecimals ?? undefined);
  // From zero, or with something under it, a percentage says nothing that is understood.
  const relative = (one: unknown, base: unknown) =>
    (toNumber(base) ?? 0) > 0 && (toNumber(one) ?? 0) >= 0;
  return {
    value,
    signed,
    toneOf: (amount) => toneOf(amount, goodWhen),
    sizeOf: ({ value: now, base }) => {
      const amount = amountIn(now, base);
      if (amount === null || chosen.differences === "amount") return amount;
      const { change, points } = changeOf(now, base);
      return points ? change : amount / Math.abs(base || 1);
    },
    change: (one, base) => {
      const { change, text, points } = changeOf(one, base);
      const amount = amountIn(one, base);
      const tone = toneOf(points || change !== null ? change : amount, goodWhen);
      const word =
        tone === "up" ? shared("tone.good") : tone === "down" ? shared("tone.bad") : null;
      if (amount === null)
        return { main: text, other: null, both: null, tone: "quiet", word: null };
      // Between two percentages the difference already is in points.
      if (points) {
        const said = shared("points", { value: text });
        return { main: said, other: said, both: said, tone, word };
      }
      const said = signed(amount);
      if (!relative(one, base)) return { main: said, other: said, both: said, tone, word };
      return {
        main: chosen.differences === "amount" ? said : text,
        other: said,
        both: `${said} · ${text}`,
        tone,
        word,
      };
    },
  };
}

/** The second figure of each name, if the page brings one. */
function detailOf(main: WidgetResult, chosen: RankingOptions, write: Writers) {
  const at = slotIndex(main, "detail");
  if (at < 0) return null;
  const column = main.columns[at];
  const text = write.value(column, {
    format: chosen.detailFormat,
    decimals: chosen.detailDecimals,
    abbreviate: chosen.abbreviate,
  });
  return {
    name: columnLabel(column, main.slots.detail?.[0] ?? ""),
    text: (row: number) => text(main.rows[row]?.[at]),
  };
}

/** What the list has found in its figures, over it. Choosing one tells its lines apart. */
function Summary({
  main,
  own,
  contrast,
  ranking,
  say,
  nameOf,
  measure,
  lit,
  onLit,
  chosen,
  goodWhen,
  write,
}: {
  main: WidgetResult;
  own: Measure;
  contrast: Contrast | null;
  ranking: Ranking;
  say: Sayer;
  nameOf: (entry: Entry) => string;
  measure: string;
  lit: Lit | null;
  onLit: (key: Lit) => void;
  chosen: RankingOptions;
  goodWhen: RankingOptions["goodWhen"];
  write: Writers;
}) {
  const t = useTranslations("widgets.rankingList");
  const f = useTranslations("widgets.figures");
  const shared = useTranslations("widgets.shared");
  const count = write.of(COUNT);
  const { total, half, below, mover, highest, lowest, entries } = ranking;
  const summary = total === null ? null : summaryOf(own, contrast, "total");
  const of = (some: number) => t("of", { some: count(some), all: count(ranking.count) });
  const found: { readonly key: Lit; readonly said: Finding }[] = [];
  const one = (key: Lit, label: string, entry: Entry | null) => {
    if (entry)
      found.push({ key, said: { label, figure: nameOf(entry), unit: say.value(entry.value) } });
  };
  if (total === null && entries.length > 1) {
    one("highest", t("highest", { measure }), highest);
    if (lowest !== highest) one("lowest", t("lowest", { measure }), lowest);
  }
  if (half > 0)
    found.push({ key: "half", said: { label: t("halfBy"), figure: of(half), unit: "" } });
  else if (below > 0)
    found.push({ key: "below", said: { label: t("below"), figure: of(below), unit: "" } });
  // What was already said by its name is not said again.
  if (mover && !(total === null && (mover === highest || mover === lowest))) {
    found.push({
      key: "mover",
      said: {
        label: t((mover.amount ?? 0) > 0 ? "grewMost" : "fellMost"),
        figure: nameOf(mover),
        unit: write.isPercent(own.column, chosen)
          ? say.change(mover.value, mover.base).main
          : say.signed(mover.amount),
        tone: say.toneOf(mover.amount),
      },
    });
  }
  if (!summary && found.length === 0) return null;
  const said = summary
    ? saySummary({
        name: measure,
        when: periodNames(main, write)?.current ?? f("total"),
        own,
        contrast,
        summary,
        swatch: "",
        form: chosen,
        changeDecimals: chosen.changeDecimals,
        goodWhen,
        write,
        shared,
      })
    : null;
  return (
    <div className="flex min-w-0 flex-wrap items-start gap-x-9 gap-y-3 px-card pb-3">
      {said ? (
        <Headline
          summary={{ ...said, base: null, amount: said.change === null ? said.amount : null }}
          t={f as FigureTranslate}
          shared={shared as SharedTranslate}
        />
      ) : null}
      {found.map(({ key, said: finding }) => (
        <Told
          key={key}
          said={finding}
          marked={lit === key}
          onMark={() => onLit(key)}
          hint={t("tell")}
        />
      ))}
    </div>
  );
}
