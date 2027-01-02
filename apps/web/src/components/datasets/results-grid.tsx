"use client";

import type { DatasetColumn } from "@mixto/core";
import type { FormatEnvironment } from "@mixto/core/format";
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DataGlyph } from "@/components/workbench/data-glyph";
import {
  nothing,
  rangeEnds,
  type SketchedColumn,
  sketchColumn,
  spreads,
} from "@/lib/dataset-table/column-sketch";
import { barsOf, type Look, lookAt, sameLook, withBar } from "@/lib/dataset-table/looking";
import {
  type Cells,
  cellsOf,
  type TableColumn,
  type TableRows,
} from "@/lib/dataset-table/table-rows";
import { writerIn } from "@/lib/dataset-table/write-value";
import { cellView } from "@/lib/grid-cells";
import { inTurns } from "@/lib/in-turns";
import { rowWindow } from "@/lib/virtual-rows";
import { ColumnCaption, ColumnDrawing, TouchDrawing } from "./column-drawing";
import { useTableRowHeight } from "./table-row-height";
import { useLookText } from "./use-look-text";
import type { Looks } from "./use-looks";

/** How the workspace writes numbers, amounts and dates, and where its week starts. */
export type TableEnvironment = Pick<FormatEnvironment, "locale" | "timeZone" | "currency"> & {
  readonly weekStart?: number;
};

/** With how many rows the width of a column is worked out. */
const WIDTH_SAMPLE = 60;
const CHAR_WIDTH = 7.5;
/** A letter of what is said under the drawing. */
const CAPTION_WIDTH = 6.3;
const COLUMN_WIDTH = { min: 120, max: 340 };

type Table = Pick<TableRows, "columns" | "rows" | "own">;
type Rows = TableRows["rows"];

function useWriters(
  shown: readonly DatasetColumn[],
  table: Table,
  { locale, timeZone, currency }: TableEnvironment,
) {
  return useMemo(
    () => shown.map((column, at) => writerIn(table, at, column, { locale, timeZone, currency })),
    [shown, table, locale, timeZone, currency],
  );
}

/** What each column brings, kept for as long as its rows are, or what it is calculated with. */
interface Sketches {
  readonly rows: WeakMap<Rows, (SketchedColumn | undefined)[]>;
  readonly own: WeakMap<Cells, SketchedColumn>;
}

/**
 * What each column brings. It is worked out after the rows are seen, bit by bit: with a hundred thousand of
 * them, the screen does not wait for it. It is kept for as long as they are: looking for some of them in
 * another place and coming back, or changing the formula of one column, does not work out the others again.
 */
function useSketches(table: Table, { timeZone, weekStart }: TableEnvironment) {
  const [kept] = useState<Sketches>(() => ({ rows: new WeakMap(), own: new WeakMap() }));
  /** The last one of each calculated column: it stays until the next one is ready. */
  const before = useRef(new Map<string, { readonly type: string; readonly of: SketchedColumn }>());
  const [, setTurn] = useState(0);
  const { columns, rows, own } = table;
  const ownAt = useCallback(
    (at: number) => own?.[at - (columns.length - own.length)],
    [own, columns],
  );
  const find = (at: number): SketchedColumn | undefined => {
    const cells = ownAt(at);
    return cells === undefined ? kept.rows.get(rows)?.[at] : kept.own.get(cells);
  };
  useEffect(() => {
    function* work() {
      for (const [at, column] of columns.entries()) {
        const cells = ownAt(at);
        const known = cells === undefined ? kept.rows.get(rows)?.[at] : kept.own.get(cells);
        if (known !== undefined) continue;
        const closed = column.masked === true || column.unmade === true;
        if (cells !== undefined && !closed) {
          for (let row = 0; row < rows.length; row += 1) {
            cells(row);
            if (row % 256 === 0) yield;
          }
        }
        const sketched = closed
          ? nothing(rows.length, 0)
          : sketchColumn(
              rows.length,
              cellsOf({ columns, rows, ...(own ? { own } : {}) }, at),
              column.type,
              {
                timeZone,
                weekStart,
              },
            );
        if (cells === undefined) {
          const all = [...(kept.rows.get(rows) ?? [])];
          all[at] = sketched;
          kept.rows.set(rows, all);
        } else {
          kept.own.set(cells, sketched);
          before.current.set(column.name, { type: column.type, of: sketched });
        }
        setTurn((turn) => turn + 1);
        yield;
      }
    }
    return inTurns(work());
  }, [columns, rows, own, ownAt, timeZone, weekStart, kept]);
  return columns.map((column, at): SketchedColumn | null => {
    const found = find(at);
    if (found !== undefined) return found;
    const last = column.calculated === true ? before.current.get(column.name) : undefined;
    return last?.type === column.type ? last.of : null;
  });
}

/** What the table shows of a column while it is being made over it (ADR 0520). */
export interface GridMaking {
  /** Its name among those that are seen; `null`: it gives nothing yet, and it is drawn at the end. */
  readonly name: string | null;
  readonly label: string;
  /** What is seen of it is from before something that is wrong. */
  readonly stale: boolean;
  /** It has just given something for the first time: it comes in. */
  readonly fresh: boolean;
  readonly uses: ReadonlySet<string>;
  /** Whether a column can go in the place that waits; `null`: none does. */
  readonly serves: (column: string) => boolean | null;
  /** A column was touched; `null` while touching them says nothing. */
  readonly onTouch: ((column: string) => void) | null;
  /** The place of each row that is seen; `null`: all of them are. */
  readonly only: Uint32Array | null;
}

/** With less room than this, what adds a column is only its sign, over the edge. */
const ROOM_TO_ADD = 170;
const ADD_WIDTH = 44;
/** The room of the one that is being made, which does not change with what it gives. */
const MADE_WIDTH = { wide: 184, narrow: 136 };
/** Under this, the table is on a phone. */
const NARROW_TABLE = 520;
const HEAD = "flex w-full min-w-0 flex-col gap-1.5 px-2.5 pt-2.5 pb-2 text-left";
/** The last rows that come in one after the other. */
const LAST_IN = 26;
/** A column being made goes over those that pass under it. */
const TINTED = "bg-[color-mix(in_srgb,var(--mx-primary)_5%,var(--mx-background))]";
const TINTED_HEAD = "bg-[color-mix(in_srgb,var(--mx-primary)_10%,var(--mx-background))]";
const AT_THE_EDGE = "sticky right-0 border-l border-l-border-strong";

/**
 * The rows of a table, edge to edge: fixed header, scroll in both directions and only the rows in
 * sight in the page tree, so that thousands of them do not make it slow. Over each column goes what
 * it brings: touching its header chooses it, and touching one of its bars looks at those rows.
 *
 * Columns go by position: the source may repeat a name or give it empty.
 */
export function ResultsGrid({
  table,
  shown,
  environment,
  selected = null,
  onSelect,
  looks = null,
  sample = table,
  making = null,
  onAdd,
}: {
  table: Table;
  /** What the dataset says of each one, in the same order. */
  shown: readonly DatasetColumn[];
  environment: TableEnvironment;
  /** The name of the chosen column. */
  selected?: string | null;
  onSelect?: (column: string) => void;
  /** Which of them are being looked at, and how others are chosen. Without it, all are seen. */
  looks?: Pick<Looks, "chosen" | "looked" | "choose"> | null;
  /** The rows whose width the columns keep, when these take the place of others. */
  sample?: Table;
  /** The calculated column that is being made or changed. */
  making?: GridMaking | null;
  /** Starts a calculated column. Without it, none can be added here. */
  onAdd?: (() => void) | undefined;
}) {
  const { columns, rows } = table;
  const t = useTranslations("datasets.grid");
  const rowHeight = useTableRowHeight();
  const viewport = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(384);
  const [room, setRoom] = useState(0);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => {
      setHeight(element.clientHeight);
      setRoom(element.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const writers = useWriters(shown, table, environment);
  const sketches = useSketches(table, environment);
  const lookText = useLookText(environment);
  const looked = making === null ? (looks?.looked ?? null) : making.only;
  const count = looked?.length ?? rows.length;
  // Other rows are seen from the first one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: what changes is which rows are seen
  useEffect(() => {
    viewport.current?.scrollTo({ top: 0 });
  }, [looked]);
  const nameOf = (at: number): string => {
    const column = shown[at];
    return column?.label ?? column?.name ?? columns[at]?.name ?? "";
  };
  const widths = useMemo(
    () =>
      columns.map((column, at) => {
        const own = shown[at];
        const cells = cellsOf(sample, at);
        const texts = Array.from(
          { length: Math.min(WIDTH_SAMPLE, sample.rows.length) },
          (_, row) => writers[at]?.(cells(row)) ?? "",
        );
        const head = (own?.label ?? own?.name ?? column.name).length + 4;
        const longest = texts.reduce((most, one) => (one.length > most.length ? one : most), "");
        // Whole numbers and dates are said from the lowest to the highest one, in one line.
        const range = spreads(column.type) ? rangeEnds(longest, longest) : null;
        const said = range === null ? 0 : (range.from.length + range.to.length + 4) * CAPTION_WIDTH;
        const wide = Math.max(Math.max(head, longest.length) * CHAR_WIDTH, said) + 24;
        return Math.round(Math.min(COLUMN_WIDTH.max, Math.max(COLUMN_WIDTH.min, wide)));
      }),
    [columns, shown, sample, writers],
  );

  // A name may repeat: what the dataset says of it holds for all of them, and they are marked together.
  const isSelected = (at: number) => selected !== null && shown[at]?.name === selected;
  // Choosing a column in the list brings it into sight here.
  const chosen = selected === null ? -1 : shown.findIndex((one) => one.name === selected);
  useEffect(() => {
    if (chosen < 0) return;
    viewport.current
      ?.querySelector(`[data-column="${chosen}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [chosen]);

  const win = rowWindow({
    scrollTop,
    viewportHeight: height,
    rowHeight,
    total: count,
  });
  const slice =
    looked === null
      ? Array.from({ length: win.end - win.start }, (_, offset) => win.start + offset)
      : [...looked.subarray(win.start, win.end)];
  const cells = columns.map((_, at) => cellsOf(table, at));
  const below = win.totalHeight - win.offsetTop - slice.length * rowHeight;
  // One that gives nothing yet has no values, and it has its place all the same.
  const pending = making !== null && making.name === null ? making : null;
  const madeAt = making === null ? -1 : columns.findIndex((one) => one.name === making.name);
  const madeWidth = room > 0 && room < NARROW_TABLE ? MADE_WIDTH.narrow : MADE_WIDTH.wide;
  const sizes = widths.map((width, c) => (c === madeAt ? madeWidth : width));
  const wide = sizes.reduce((all, one) => all + one, 0);
  const adds = onAdd !== undefined && making === null;
  const narrow = room - wide < ROOM_TO_ADD;
  // The last one is only air: with few columns, each one keeps the width of what it brings.
  const across = columns.length + (pending === null ? 1 : 2);

  // What it is made with stays in sight beside it: on a phone only one or two columns fit.
  const uses = making?.uses;
  useEffect(() => {
    const element = viewport.current;
    if (element === null || uses === undefined || uses.size === 0) return;
    const heads = [...element.querySelectorAll<HTMLElement>("th[data-used]")];
    if (heads.length === 0) return;
    const own = element.querySelector<HTMLElement>("th[data-making]")?.offsetWidth ?? 0;
    const free = element.clientWidth - own;
    const end = Math.max(...heads.map((one) => one.offsetLeft + one.offsetWidth));
    const start = Math.min(...heads.map((one) => one.offsetLeft));
    if (end > element.scrollLeft + free) element.scrollLeft = end - free;
    else if (start < element.scrollLeft) element.scrollLeft = start;
  }, [uses]);

  return (
    <section
      ref={viewport}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: it is needed to move through the table with the keyboard
      tabIndex={0}
      aria-label={t("label")}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      className="relative h-full min-h-0 overflow-auto overscroll-contain bg-background outline-offset-[-2px] [scrollbar-width:thin]"
    >
      <table
        aria-rowcount={count + 1}
        className="w-full table-fixed border-separate border-spacing-0 text-body"
        style={{
          minWidth: wide + (pending === null ? (adds && narrow ? ADD_WIDTH : 0) : madeWidth),
        }}
      >
        <colgroup>
          {sizes.map((width, c) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: columns go by position and a name may repeat
            <col key={c} style={{ width }} />
          ))}
          {pending === null ? null : <col style={{ width: madeWidth }} />}
          <col style={adds && narrow ? { width: ADD_WIDTH } : undefined} />
        </colgroup>
        <thead className="sticky top-0 layer-sticky bg-background">
          <tr className="text-left">
            {columns.map((column, c) => {
              const name = nameOf(c);
              const isMade = c === madeAt;
              const isUsed = making?.uses.has(column.name) === true;
              const serves = isMade ? null : (making?.serves(column.name) ?? null);
              const isChosen = making === null && isSelected(c);
              const sketched = sketches[c] ?? null;
              const own = looks?.chosen.find((one) => one.at === c) ?? null;
              const look = shown[c];
              const touched =
                looks !== null &&
                making === null &&
                sketched !== null &&
                column.masked !== true &&
                column.unmade !== true;
              const inside = (
                <>
                  <span className="flex h-5 min-w-0 items-center gap-2">
                    <DataGlyph
                      type={column.type}
                      calculated={column.calculated === true}
                      note={column.masked === true ? "hidden" : null}
                      className={isChosen || isMade || isUsed ? "" : "text-muted-foreground"}
                    />
                    <span className="min-w-0 truncate font-emphasis">
                      {isMade ? making?.label : name === "" ? t("unnamed") : name}
                    </span>
                  </span>
                  {column.masked === true || column.unmade === true ? (
                    <span
                      className={`flex h-14 items-end pb-1 text-caption font-regular ${column.unmade === true ? "text-danger" : "text-muted-foreground"}`}
                    >
                      {t(column.unmade === true ? "unmade" : "protected")}
                    </span>
                  ) : (
                    <span
                      className={`flex flex-col gap-1 ${isMade && making?.stale ? "opacity-55" : ""}`}
                    >
                      {touched ? (
                        <span className="h-9" />
                      ) : (
                        <ColumnDrawing
                          sketched={sketched}
                          arrives={isMade && making?.fresh === true}
                        />
                      )}
                      <ColumnCaption
                        sketched={sketched}
                        write={writers[c] ?? String}
                        chosen={
                          own === null || look === undefined || making !== null
                            ? null
                            : lookText(own, look)
                        }
                      />
                    </span>
                  )}
                </>
              );
              return (
                <th
                  // biome-ignore lint/suspicious/noArrayIndexKey: columns go by position and a name may repeat
                  key={c}
                  scope="col"
                  data-column={c}
                  data-used={isUsed || undefined}
                  data-making={isMade || undefined}
                  title={column.name === name || isMade ? undefined : column.name}
                  className={`border-r border-b p-0 align-top ${
                    isMade
                      ? `layer-sticky text-primary ${AT_THE_EDGE} ${TINTED_HEAD}`
                      : `relative ${isChosen ? "bg-primary/10 text-primary" : isUsed ? "text-primary" : ""}`
                  }`}
                >
                  {isUsed ? (
                    <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-primary" />
                  ) : null}
                  {isMade ||
                  (making === null ? onSelect === undefined : making.onTouch === null) ? (
                    <div className={HEAD}>{inside}</div>
                  ) : (
                    <button
                      type="button"
                      {...(making === null
                        ? { "aria-pressed": isChosen }
                        : { "aria-disabled": serves === false })}
                      className={`${HEAD} motion-colors ${
                        serves === false
                          ? "cursor-default opacity-45"
                          : serves === true
                            ? "cursor-copy hover:bg-primary/10 hover:text-primary"
                            : isChosen
                              ? ""
                              : "hover:bg-accent hover:text-accent-foreground"
                      }`}
                      onClick={() => {
                        if (making === null) onSelect?.(look?.name ?? column.name);
                        else if (serves !== false) making.onTouch?.(look?.name ?? column.name);
                      }}
                    >
                      {inside}
                    </button>
                  )}
                  {looks === null || sketched === null || !touched ? null : (
                    // Over the room the drawing has in the header, and not inside what chooses it.
                    <div className="absolute inset-x-2.5 top-9">
                      <ColumnTouch
                        at={c}
                        name={name === "" ? t("unnamed") : name}
                        column={column}
                        sketched={sketched}
                        looks={looks}
                        say={lookText}
                        {...(look === undefined ? {} : { shown: look })}
                      />
                    </div>
                  )}
                </th>
              );
            })}
            {pending === null ? null : (
              <th
                scope="col"
                data-making
                className={`layer-sticky border-r border-b p-0 align-top text-primary ${AT_THE_EDGE} ${TINTED_HEAD}`}
              >
                <div className={HEAD}>
                  <span className="flex h-5 min-w-0 items-center gap-2">
                    <DataGlyph type="text" calculated />
                    <span className="min-w-0 truncate font-emphasis">{pending.label}</span>
                  </span>
                  <span className="flex flex-col gap-1">
                    <span className="h-9 border-b border-dashed border-input-border" />
                    <span className="block h-4 truncate text-caption font-regular text-muted-foreground">
                      {t("notYet")}
                    </span>
                  </span>
                </div>
              </th>
            )}
            {adds ? (
              <th
                className={`border-b p-0 align-top ${narrow ? "sticky right-0 layer-sticky border-l bg-background" : ""}`}
              >
                <button
                  type="button"
                  aria-label={t("add")}
                  title={t("add")}
                  className={`flex h-25 w-full items-start gap-2 whitespace-nowrap py-2.5 text-left font-emphasis text-muted-foreground motion-colors hover:bg-primary/10 hover:text-primary ${narrow ? "justify-center px-0" : "px-3"}`}
                  onClick={onAdd}
                >
                  <Plus aria-hidden className="size-4 shrink-0" />
                  {narrow ? null : t("add")}
                </button>
              </th>
            ) : (
              <td className="border-b p-0" />
            )}
          </tr>
        </thead>
        <tbody>
          {win.offsetTop > 0 ? (
            <tr aria-hidden style={{ height: win.offsetTop }}>
              <td colSpan={across} />
            </tr>
          ) : null}
          {slice.map((row, offset) => {
            const index = win.start + offset;
            return (
              <tr
                key={index}
                aria-rowindex={index + 2}
                className="hover:bg-muted"
                style={{ height: rowHeight }}
              >
                {columns.map((column, c) => {
                  const isMade = c === madeAt;
                  const edge = `truncate border-r border-b px-2.5 ${
                    isMade
                      ? `${AT_THE_EDGE} ${TINTED}`
                      : making === null && isSelected(c)
                        ? "bg-primary/5"
                        : ""
                  }`;
                  // A protected column arrives empty to whoever cannot see it (ADR 0032): that empty
                  // is not a piece of data, and is not shown as a null. Nor is one without a calculation.
                  if (column.masked === true || column.unmade === true) {
                    return (
                      <td
                        // biome-ignore lint/suspicious/noArrayIndexKey: columns go by position and a name may repeat
                        key={c}
                        className={`${edge} text-muted-foreground`}
                      >
                        {column.masked === true ? t("protected") : null}
                      </td>
                    );
                  }
                  const value = cells[c]?.(row);
                  const cell = cellView(value, column.type);
                  const text = cell.isNull ? (
                    <span className="text-muted-foreground">{t("null")}</span>
                  ) : (
                    writers[c]?.(value)
                  );
                  const arrives = isMade && making?.fresh === true && offset <= LAST_IN;
                  return (
                    <td
                      // biome-ignore lint/suspicious/noArrayIndexKey: columns go by position and a name may repeat
                      key={c}
                      className={`${edge} ${cell.align === "end" ? "text-right numeric" : ""}`}
                      title={cell.text}
                    >
                      {isMade ? (
                        <span
                          className={`inline-block max-w-full truncate align-bottom ${arrives ? "value-arrives" : ""} ${making?.stale ? "opacity-55" : ""}`}
                          style={arrives ? ({ "--at": offset } as CSSProperties) : undefined}
                        >
                          {text}
                        </span>
                      ) : (
                        text
                      )}
                    </td>
                  );
                })}
                {pending === null ? null : (
                  <td className={`border-r border-b ${AT_THE_EDGE} ${TINTED}`} />
                )}
                <td
                  className={`border-b ${adds && narrow ? "sticky right-0 border-l bg-background" : ""}`}
                />
              </tr>
            );
          })}
          {below > 0 ? (
            <tr aria-hidden style={{ height: below }}>
              <td colSpan={across} />
            </tr>
          ) : null}
        </tbody>
      </table>
    </section>
  );
}

/** The drawing of a column with its bars to touch: which rows each one is, and what it changes. */
function ColumnTouch({
  at,
  name,
  column,
  shown,
  sketched,
  looks,
  say,
}: {
  at: number;
  name: string;
  column: TableColumn;
  shown?: DatasetColumn;
  sketched: SketchedColumn;
  looks: Pick<Looks, "chosen" | "looked" | "choose">;
  say: ReturnType<typeof useLookText>;
}) {
  const { sketch } = sketched;
  const own = looks.chosen.find((one) => one.at === at) ?? null;
  const sayBar = useCallback(
    (bar: number) => {
      const one = lookAt(at, column, sketch, [bar, bar]);
      return one === null || shown === undefined ? "" : say(one, shown);
    },
    [at, column, sketch, shown, say],
  );
  return (
    <TouchDrawing
      name={name}
      sketched={sketched}
      look={own}
      looked={looks.looked}
      say={sayBar}
      onBars={(first, last, more) => {
        if (more && own !== null) {
          const inside = barsOf(own, sketch);
          // Several at once are added; one alone is also how it is left out.
          let next: Look | null = own;
          for (let bar = first; bar <= last && next !== null; bar += 1) {
            if (first === last || !inside.includes(bar)) next = withBar(next, sketch, bar);
          }
          return looks.choose(at, next);
        }
        const next = lookAt(at, column, sketch, [first, last]);
        // Touching the same again is how it stops being looked at.
        looks.choose(at, next === null || (own !== null && sameLook(own, next)) ? null : next);
      }}
    />
  );
}
