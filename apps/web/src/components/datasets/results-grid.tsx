"use client";

import type { DatasetColumn } from "@mixto/core";
import type { FormatEnvironment } from "@mixto/core/format";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DataGlyph } from "@/components/workbench/data-glyph";
import type { RunColumnDto } from "@/lib/dataset-api";
import {
  nothing,
  rangeEnds,
  type SketchedColumn,
  sketchColumn,
  spreads,
} from "@/lib/dataset-table/column-sketch";
import { barsOf, type Look, lookAt, sameLook, withBar } from "@/lib/dataset-table/looking";
import { writerOf } from "@/lib/dataset-table/write-value";
import { cellView } from "@/lib/grid-cells";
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

type Rows = readonly (readonly unknown[])[];

function useWriters(shown: readonly DatasetColumn[], environment: TableEnvironment) {
  const { locale, timeZone, currency } = environment;
  return useMemo(
    () => shown.map((column) => writerOf(column, { locale, timeZone, currency })),
    [shown, locale, timeZone, currency],
  );
}

const NOT_YET: readonly SketchedColumn[] = [];

/**
 * What each column brings. It is worked out after the rows are seen, column by column: with a
 * hundred thousand rows, the screen does not wait for it. It is kept for as long as the rows are:
 * looking for some of them in another place and coming back does not work it out again.
 */
function useSketches(
  columns: readonly RunColumnDto[],
  rows: Rows,
  { timeZone, weekStart }: TableEnvironment,
) {
  const [kept] = useState(() => new WeakMap<Rows, readonly SketchedColumn[]>());
  const [, setTurn] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const done = [...(kept.get(rows) ?? [])];
    if (done.length >= columns.length) return;
    const next = () => {
      const until = performance.now() + 12;
      while (done.length < columns.length && performance.now() < until) {
        const column = columns[done.length];
        done.push(
          column === undefined || column.masked === true
            ? nothing(rows, 0)
            : sketchColumn(rows, done.length, column.type, { timeZone, weekStart }),
        );
      }
      kept.set(rows, [...done]);
      setTurn((turn) => turn + 1);
      if (done.length < columns.length) timer = setTimeout(next, 0);
    };
    timer = setTimeout(next, 0);
    return () => clearTimeout(timer);
  }, [columns, rows, timeZone, weekStart, kept]);
  return kept.get(rows) ?? NOT_YET;
}

/**
 * The rows of a table, edge to edge: fixed header, scroll in both directions and only the rows in
 * sight in the page tree, so that thousands of them do not make it slow. Over each column goes what
 * it brings: touching its header chooses it, and touching one of its bars looks at those rows.
 *
 * Columns go by position: the source may repeat a name or give it empty.
 */
export function ResultsGrid({
  columns,
  shown,
  rows,
  environment,
  selected = null,
  onSelect,
  looks = null,
  sample = rows,
}: {
  columns: readonly RunColumnDto[];
  /** What the dataset says of each one, in the same order. */
  shown: readonly DatasetColumn[];
  rows: Rows;
  environment: TableEnvironment;
  /** The name of the chosen column. */
  selected?: string | null;
  onSelect?: (column: string) => void;
  /** Which of them are being looked at, and how others are chosen. Without it, all are seen. */
  looks?: Pick<Looks, "chosen" | "looked" | "choose"> | null;
  /** The rows whose width the columns keep, when these take the place of others. */
  sample?: Rows;
}) {
  const t = useTranslations("datasets.grid");
  const rowHeight = useTableRowHeight();
  const viewport = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(384);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    setHeight(element.clientHeight);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const writers = useWriters(shown, environment);
  const sketches = useSketches(columns, rows, environment);
  const lookText = useLookText(environment);
  const looked = looks?.looked ?? null;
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
        const texts = sample.slice(0, WIDTH_SAMPLE).map((row) => writers[at]?.(row[at]) ?? "");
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
      ? rows.slice(win.start, win.end)
      : [...looked.subarray(win.start, win.end)].map((at) => rows[at] ?? []);
  const below = win.totalHeight - win.offsetTop - slice.length * rowHeight;
  // The last one is only air: with few columns, each one keeps the width of what it brings.
  const across = columns.length + 1;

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
        style={{ minWidth: widths.reduce((all, one) => all + one, 0) }}
      >
        <colgroup>
          {widths.map((width, c) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: columns go by position and a name may repeat
            <col key={c} style={{ width }} />
          ))}
          <col />
        </colgroup>
        <thead className="sticky top-0 layer-sticky bg-background">
          <tr className="text-left">
            {columns.map((column, c) => {
              const name = nameOf(c);
              const isChosen = isSelected(c);
              const sketched = sketches[c] ?? null;
              const own = looks?.chosen.find((one) => one.at === c) ?? null;
              const look = shown[c];
              const touched = looks !== null && sketched !== null && column.masked !== true;
              const inside = (
                <>
                  <span className="flex h-5 min-w-0 items-center gap-2">
                    <DataGlyph
                      type={column.type}
                      note={column.masked === true ? "hidden" : null}
                      className={isChosen ? "" : "text-muted-foreground"}
                    />
                    <span className="min-w-0 truncate font-emphasis">
                      {name === "" ? t("unnamed") : name}
                    </span>
                  </span>
                  {column.masked === true ? (
                    <span className="flex h-14 items-end pb-1 text-caption font-regular text-muted-foreground">
                      {t("protected")}
                    </span>
                  ) : (
                    <span className="flex flex-col gap-1">
                      {touched ? <span className="h-9" /> : <ColumnDrawing sketched={sketched} />}
                      <ColumnCaption
                        sketched={sketched}
                        write={writers[c] ?? String}
                        chosen={own === null || look === undefined ? null : lookText(own, look)}
                      />
                    </span>
                  )}
                </>
              );
              const shape = "flex w-full min-w-0 flex-col gap-1.5 px-2.5 pt-2.5 pb-2 text-left";
              return (
                <th
                  // biome-ignore lint/suspicious/noArrayIndexKey: columns go by position and a name may repeat
                  key={c}
                  scope="col"
                  data-column={c}
                  title={column.name === name ? undefined : column.name}
                  className={`relative border-r border-b p-0 align-top ${isChosen ? "bg-primary/10 text-primary" : ""}`}
                >
                  {onSelect === undefined ? (
                    <div className={shape}>{inside}</div>
                  ) : (
                    <button
                      type="button"
                      aria-pressed={isChosen}
                      className={`${shape} motion-colors ${isChosen ? "" : "hover:bg-accent hover:text-accent-foreground"}`}
                      onClick={() => onSelect(shown[c]?.name ?? column.name)}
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
            <td className="border-b p-0" />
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
                  const edge = `truncate border-r border-b px-2.5 ${isSelected(c) ? "bg-primary/5" : ""}`;
                  // A protected column arrives empty to whoever cannot see it (ADR 0032): that empty
                  // is not a piece of data, and is not shown as a null.
                  if (column.masked === true) {
                    return (
                      <td
                        // biome-ignore lint/suspicious/noArrayIndexKey: columns go by position and a name may repeat
                        key={c}
                        className={`${edge} text-muted-foreground`}
                      >
                        {t("protected")}
                      </td>
                    );
                  }
                  const cell = cellView(row[c], column.type);
                  return (
                    <td
                      // biome-ignore lint/suspicious/noArrayIndexKey: columns go by position and a name may repeat
                      key={c}
                      className={`${edge} ${cell.align === "end" ? "text-right numeric" : ""}`}
                      title={cell.text}
                    >
                      {cell.isNull ? (
                        <span className="text-muted-foreground">{t("null")}</span>
                      ) : (
                        writers[c]?.(row[c])
                      )}
                    </td>
                  );
                })}
                <td className="border-b" />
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
  column: RunColumnDto;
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
