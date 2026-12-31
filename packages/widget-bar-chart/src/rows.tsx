/**
 * Bars that lie, as a table (ADR 0336): a line per name, with the bar behind it and its figures at
 * the end. It is sorted by any of them, and the ones that do not fit at first are asked for. The
 * name is read whole, however long it is, because it is what tells one from another.
 */
import type { WidgetResult } from "@mixto/widgets";
import { barShare, maxAbsOf } from "@mixto/widgets-kit/bar";
import type { ColumnGroup } from "@mixto/widgets-kit/columns";
import { canTotal, gather } from "@mixto/widgets-kit/columns";
import { toNumber } from "@mixto/widgets-kit/numbers";
import { FIGURE_TONES, type FigureTone, type PlotRoom } from "@mixto/widgets-kit/plot-columns";
import { useState } from "react";
import { sortedBy } from "./model";
import type { RestLook } from "./options";

/** A figure of each row. */
export interface RowColumn {
  readonly key: string;
  readonly name: string;
  readonly values: readonly unknown[];
  readonly text: (row: number) => string;
  readonly tone?: ((row: number) => FigureTone) | undefined;
  /** What several rows make together, written; `null` if they make nothing. */
  readonly together: (rows: readonly number[]) => string | null;
  /** The bars that go with it, if they are not its own values. */
  readonly bars?: readonly unknown[] | undefined;
}

export interface RowTexts {
  readonly caption: string;
  readonly head: string;
  readonly sortBy: (column: string) => string;
  readonly others: (count: number) => string;
  readonly all: string;
  readonly fewer: string;
}

/** What several rows make together of a measure; `null` if it is not added up. */
export const totalOf = (
  column: WidgetResult["columns"][number] | undefined,
  values: readonly unknown[],
  rows: readonly number[],
): unknown =>
  canTotal(column)
    ? gather(
        column,
        rows.map((row) => values[row]),
        { from: 0, to: Math.max(0, rows.length - 1) },
      )
    : null;

const AIR = 24;
/** What the names keep at least: what does not fit beside them is said of the one that is chosen. */
const NAME_SHARE = 0.42;
const NAME_LEAST = 120;

/** The columns that fit beside the names, in the order they are given. */
export function columnsThatFit(
  columns: readonly RowColumn[],
  count: number,
  room: PlotRoom,
): number {
  let left = room.width - room.inset - Math.max(NAME_LEAST, room.width * NAME_SHARE);
  let fit = 0;
  for (const column of columns) {
    const texts = Array.from({ length: count }, (_, row) => column.text(row));
    left -= Math.max(...[column.name, ...texts].map(room.widthOf)) + AIR;
    // The first one is what the bars are about.
    if (left < 0 && fit > 0) break;
    fit += 1;
  }
  return fit;
}

const FIGURE_CELL = "numeric relative whitespace-nowrap py-2 pl-3 text-right last:pr-card";
/** Of the whole row, which is what it is placed in, and not of the cell with the name. */
const BAR =
  "pointer-events-none absolute inset-y-0.5 left-0 h-auto w-[97%] appearance-none border-0 bg-transparent [&::-moz-progress-bar]:rounded-r-theme-small [&::-moz-progress-bar]:bg-current [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:rounded-r-theme-small [&::-webkit-progress-value]:bg-current";

export function Rows({
  view,
  names,
  columns,
  tint,
  strong,
  signs,
  reach,
  rest,
  most,
  named,
  ruled,
  chosen,
  onChoose,
  texts,
}: {
  view: WidgetResult;
  names: readonly string[];
  columns: readonly RowColumn[];
  /** The color of the bars, as a class of the theme. */
  tint: string;
  /** All of them in a stronger color, and not only the one that is chosen. */
  strong: boolean;
  /** The colors of what is over zero and of what is under it, if the bars go by their sign. */
  signs: { readonly over: string; readonly under: string } | null;
  /** How far the longest bar goes at least. */
  reach: number;
  rest: RestLook;
  /** How many rows are seen before asking for the others. */
  most: number;
  /** The names, written; without them they are still read out loud. */
  named: boolean;
  /** A line between one row and the next. */
  ruled: boolean;
  chosen: ColumnGroup | null;
  onChoose: (row: number) => void;
  texts: RowTexts;
}) {
  /** By which column, and whether from the highest; without one, as they come. */
  const [sort, setSort] = useState<{ readonly key: string; readonly down: boolean } | null>(null);
  const [all, setAll] = useState(false);
  const [first] = columns;
  if (!first) return null;
  const by = columns.find(({ key }) => key === sort?.key) ?? null;
  const order = by ? sortedBy(view, by.values, sort?.down ?? true) : view.rows.map((_, row) => row);
  const led = by ?? first;
  const bars = led.bars ?? led.values;
  const more = order.length - most;
  // One more row takes the same as saying that there is one more.
  const shown = all || more < 2 ? order : order.slice(0, most);
  const hidden = order.slice(shown.length);
  // The others are not one of the names: next to them, their bar would leave each one without room.
  const own = order.filter((row) => row !== view.restRow);
  const drawn = (rest === "bar" || rest === "muted" ? order : own).map((row) => bars[row]);
  const longest = Math.max(reach, maxAbsOf(drawn));
  const line = ruled ? "border-b-(length:--mx-border-thin) border-border/60" : "";
  const turn = (key: string) =>
    setSort((before) => {
      if (before?.key !== key) return { key, down: true };
      return before.down ? { key, down: false } : null;
    });
  return (
    <div className="@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto border-t-(length:--mx-border-thin)">
      <table className="w-full border-separate border-spacing-0 text-body">
        <caption className="sr-only">{texts.caption}</caption>
        <thead className="sticky top-0 z-10 bg-card text-caption text-muted-foreground">
          <tr>
            <th
              scope="col"
              className="border-b-(length:--mx-border-thin) py-2 pl-card text-left font-regular"
            >
              <span className={named ? undefined : "sr-only"}>{texts.head}</span>
            </th>
            {columns.map((column) => {
              const sorted = column.key === sort?.key;
              return (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={sorted ? (sort?.down ? "descending" : "ascending") : undefined}
                  className="border-b-(length:--mx-border-thin) py-1 pl-3 text-right font-regular last:pr-card"
                >
                  <button
                    type="button"
                    aria-label={texts.sortBy(column.name)}
                    onClick={() => turn(column.key)}
                    className={`cursor-pointer whitespace-nowrap rounded-theme-small py-1 hover:text-foreground max-md:min-h-touch ${sorted ? "font-emphasis text-foreground" : ""}`}
                  >
                    {sorted ? (sort?.down ? "↓ " : "↑ ") : ""}
                    {column.name}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => {
            const value = toNumber(bars[row]);
            const others = row === view.restRow;
            const bare = others && (rest === "none" || rest === "hidden");
            const under = (value ?? 0) < 0;
            const gray = (under && !signs) || (others && rest === "muted");
            const color = signs ? (under ? signs.under : signs.over) : tint;
            const picked = chosen !== null && chosen.from <= row && row <= chosen.to;
            return (
              <tr
                key={row}
                data-enter="row"
                data-chosen={picked ? "" : undefined}
                className="group relative"
              >
                <th
                  scope="row"
                  className={`w-full max-w-0 py-2 pl-card text-left font-regular ${line}`}
                >
                  {value === null || bare ? null : (
                    <progress
                      aria-hidden="true"
                      value={barShare(value, longest)}
                      max={100}
                      data-share={barShare(value, longest)}
                      className={`${BAR} ${gray ? "text-chart-muted" : color} ${picked ? "opacity-40" : gray || strong ? "opacity-30" : "opacity-15 group-hover:opacity-25"}`}
                    />
                  )}
                  <button
                    type="button"
                    aria-pressed={picked}
                    onClick={() => onChoose(row)}
                    className={`cursor-pointer break-words hyphens-auto [hyphenate-limit-chars:10_4_4] text-left after:absolute after:inset-0 ${others ? "text-muted-foreground" : ""} ${picked ? "font-emphasis" : ""}`}
                  >
                    <span className={named ? "relative" : "sr-only"}>{names[row]}</span>
                  </button>
                </th>
                {columns.map((column) => {
                  const tone = column.tone?.(row) ?? (column.key === led.key ? "plain" : "quiet");
                  return (
                    <td
                      key={column.key}
                      className={`${FIGURE_CELL} pointer-events-none ${line} ${column.key === led.key ? "font-emphasis" : ""} ${FIGURE_TONES[others ? "quiet" : tone]}`}
                    >
                      {column.text(row)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
        {hidden.length > 0 || (all && more >= 2) ? (
          <tfoot className="text-muted-foreground">
            <tr>
              <th scope="row" className="py-2 pl-card text-left font-regular">
                {hidden.length > 0 ? `${texts.others(hidden.length)} ` : null}
                <button
                  type="button"
                  onClick={() => setAll(!all)}
                  className="cursor-pointer rounded-theme-small font-emphasis text-primary hover:underline max-md:min-h-touch"
                >
                  {all ? texts.fewer : texts.all}
                </button>
              </th>
              {columns.map((column) => (
                <td key={column.key} className={FIGURE_CELL}>
                  {hidden.length > 0 ? column.together(hidden) : null}
                </td>
              ))}
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}
