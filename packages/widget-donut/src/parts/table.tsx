/**
 * The parts one under another, each one with its figures: what a drawing cannot say with its size.
 * Its marks (`data-part`, `data-inner`) are the same ones the drawing carries: who points at one of
 * them points at both.
 */

import { PICK_TARGET } from "@mixto/widgets-kit/control";
import { coordinate } from "@mixto/widgets-kit/outline";
import { FIGURE_TONES } from "@mixto/widgets-kit/plot-columns";
import type { ReactNode } from "react";
import { type Planned, SORTED_BY } from "./columns";
import type { ColumnKey } from "./options";
import type { Inner, Order, Part } from "./reading";
import { CUT, HEAD, type RowSize } from "./rows";
import type { Compared, Sayer } from "./say";

const LINE = "border-b-(length:--mx-border-thin)";
const HEAD_TEXT = "p-0 pb-0.5 align-bottom text-caption font-regular whitespace-nowrap";
const FIGURE = "numeric p-0 pl-2.5 text-right whitespace-nowrap";
/** Up to the edge of the cell, with its padding inside: a line that is pointed at is painted whole. */
const ENDS =
  "[&>*:last-child]:pr-card [&>*:first-child]:pl-1.5 data-wide:[&>*:first-child]:pl-card";
const NAME = "w-full max-w-0 p-0 text-left font-regular";
const SORT =
  "cursor-pointer border-0 bg-transparent p-0 text-inherit hover:text-foreground aria-pressed:text-foreground";

/** The two that are ordered by touching their head, and both ways of each one. */
const SORTS: Readonly<Record<keyof typeof SORTED_BY, readonly [Order, Order]>> = {
  value: ["largest", "smallest"],
  change: ["up", "down"],
};

const isSorted = (key: ColumnKey): key is keyof typeof SORTED_BY => key in SORTED_BY;

export interface Sorting {
  readonly order: Order;
  readonly onSort: (order: Order) => void;
}

function Heads({
  columns,
  say,
  title,
  sorting,
  wide,
}: {
  columns: readonly Planned[];
  say: Sayer;
  /** What the lines are, when it has to be said. */
  title: ReactNode;
  sorting: Sorting | null;
  wide: boolean;
}) {
  return (
    <tr className={`${HEAD.row} text-muted-foreground ${ENDS}`} data-wide={wide ? "" : undefined}>
      <th scope="col" className={`${HEAD_TEXT} ${LINE} w-full max-w-0 truncate text-left`}>
        {title}
      </th>
      {columns.map(({ key, head, joins }, at) => {
        if (joins) return null;
        const after = columns.slice(at + 1).findIndex((one) => !one.joins);
        const span = after < 0 ? columns.length - at : after + 1;
        const ways = sorting && isSorted(key) ? SORTS[key] : undefined;
        const turn = ways?.indexOf(sorting?.order ?? "given") ?? -1;
        return (
          <th
            // The same column may be there twice, each one with its name.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={at}
            scope="col"
            colSpan={span}
            aria-sort={turn < 0 ? undefined : turn === 0 ? "descending" : "ascending"}
            className={`${HEAD_TEXT} ${LINE} numeric pl-2.5 text-right`}
          >
            {ways && sorting ? (
              <button
                type="button"
                aria-pressed={turn >= 0}
                aria-label={say.t("sortBy", { name: head })}
                onClick={() => sorting.onSort(ways[turn === 0 ? 1 : 0])}
                className={SORT}
              >
                {head}
                {turn < 0 ? "" : turn === 0 ? " ↓" : " ↑"}
              </button>
            ) : (
              head
            )}
          </th>
        );
      })}
    </tr>
  );
}

function Figures({
  columns,
  one,
  say,
  only,
}: {
  columns: readonly Planned[];
  one: Compared;
  say: Sayer;
  /** The ones that are written; the others keep their place. */
  only?: ((key: ColumnKey) => boolean) | undefined;
}) {
  return columns.map(({ key }, at) => {
    const { text, tone, word } = say.cell(key, one);
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: its place is what it is
      <td key={at} className={`${FIGURE} ${LINE} ${FIGURE_TONES[tone]}`}>
        {only && !only(key) ? null : (
          <span className={key === "value" ? "font-emphasis" : undefined}>{text}</span>
        )}
        {word === null || (only && !only(key)) ? null : <span className="sr-only"> {word}</span>}
      </td>
    );
  });
}

const CHEVRON = (
  <svg viewBox="0 0 10 10" aria-hidden="true" className="ml-1 inline-block size-2.5">
    <path
      d="M2 3.5 5 6.5 8 3.5"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="stroke-current stroke-(length:--mx-stroke-spark)"
    />
  </svg>
);

export interface PartsTableProps {
  readonly label: string;
  readonly lines: readonly Part[];
  /** What is subtracted: it goes under a line that says so. */
  readonly below: readonly Part[];
  readonly columns: readonly Planned[];
  readonly row: RowSize;
  readonly headed: boolean;
  readonly say: Sayer;
  /** Where each one is in the drawing, from 0 to 1: its line arrives with it. */
  readonly placeOf: (part: Part) => number;
  readonly mark: (part: Part) => ReactNode;
  readonly sorting: Sorting;
  readonly told: ReadonlySet<string>;
  readonly chosen: string | null;
  readonly onPick: (part: Part) => void;
  /** What was gathered: whether it is open, and how to change it. `null`, there is nothing in it. */
  readonly rest: { readonly open: boolean; readonly onToggle: () => void } | null;
  readonly inner: InnerLines | null;
  /** It starts at the edge of the cell, and not beside a drawing. */
  readonly wide: boolean;
  readonly scrolls: boolean;
}

export interface InnerLines {
  readonly title: string;
  readonly lines: readonly Inner[];
  /** The part each one is in, and its name if it has to be said. */
  readonly partOf: (one: Inner) => Part | undefined;
  readonly says: boolean;
}

const HOVER = "relative hover:bg-muted/60 data-told:bg-muted/60 data-chosen:bg-primary/10";

export function PartsTable(props: PartsTableProps) {
  const { label, lines, below, columns, row, headed, say, mark, told, chosen, rest, inner } = props;
  const { wide, scrolls, placeOf, onPick, sorting } = props;
  const ends = { "data-wide": wide ? "" : undefined };
  const all = columns.length + 1;
  return (
    <div className={`min-h-0 min-w-0 ${scrolls ? "overflow-y-auto overscroll-contain" : ""}`}>
      <table
        aria-label={label}
        className="w-full border-separate border-spacing-0 text-body [&_tbody>tr:last-child>*]:border-b-0"
      >
        <thead className={headed ? (scrolls ? "sticky top-0 z-1 bg-card" : undefined) : "sr-only"}>
          <Heads
            columns={columns}
            say={say}
            title={<span className="sr-only">{say.part}</span>}
            sorting={sorting}
            wide={wide}
          />
        </thead>
        <tbody>
          {lines.map((part) => {
            const name = say.name(part);
            const opens = part.kind === "rest" && rest !== null;
            return (
              <tr
                key={part.key}
                {...ends}
                data-part={part.key}
                data-enter="column"
                data-enter-at={coordinate(placeOf(part))}
                data-told={told.has(part.key) ? "" : undefined}
                data-chosen={chosen === part.key ? "" : undefined}
                className={`${row.row} ${HOVER} ${ENDS}`}
              >
                <th scope="row" className={`${NAME} ${LINE}`}>
                  <span className="flex min-w-0 items-center gap-2">
                    {mark(part)}
                    {part.kind === "gone" ? (
                      <span className="line-clamp-2 min-w-0 break-words text-muted-foreground">
                        {name}
                      </span>
                    ) : part.kind === "rest" && !opens ? (
                      <span className="line-clamp-2 min-w-0 break-words">{name}</span>
                    ) : (
                      <button
                        type="button"
                        aria-pressed={opens ? undefined : chosen === part.key}
                        aria-expanded={opens ? false : undefined}
                        onClick={opens ? rest.onToggle : () => onPick(part)}
                        className={`${PICK_TARGET} min-w-0 no-underline! ${opens ? "whitespace-nowrap" : "line-clamp-2 break-words"}`}
                      >
                        {name}
                        {opens ? CHEVRON : null}
                      </button>
                    )}
                  </span>
                </th>
                <Figures columns={columns} one={part} say={say} />
              </tr>
            );
          })}
          {rest?.open ? (
            <tr {...ends} className={`${row.row} ${HOVER} ${ENDS}`}>
              <td colSpan={all} className={`p-0 text-muted-foreground ${LINE}`}>
                <button type="button" aria-expanded onClick={rest.onToggle} className={PICK_TARGET}>
                  {say.t("fewer")}
                </button>
              </td>
            </tr>
          ) : null}
          {below.length === 0 ? null : (
            <tr {...ends} className={`${CUT.row} ${ENDS}`}>
              <td colSpan={all} className="p-0 align-bottom text-caption text-muted-foreground">
                <span className="block border-t-(length:--mx-border-thin) border-dashed border-border-strong pt-1">
                  {say.t("belowZero", { count: below.length })}
                </span>
              </td>
            </tr>
          )}
          {below.map((part) => (
            <tr
              key={part.key}
              {...ends}
              data-part={part.key}
              data-enter="column"
              data-enter-at="1"
              data-told={told.has(part.key) ? "" : undefined}
              className={`${row.row} ${HOVER} ${ENDS}`}
            >
              <th scope="row" className={`${NAME} ${LINE}`}>
                <span className="flex min-w-0 items-center gap-2">
                  {/* It is not drawn: its name only starts where the others do. */}
                  {mark(part)}
                  <span className="line-clamp-2 min-w-0 break-words">{say.name(part)}</span>
                </span>
              </th>
              <Figures columns={columns} one={part} say={say} />
            </tr>
          ))}
          {inner ? (
            <>
              <tr {...ends} className={`${CUT.row} ${ENDS}`}>
                <th
                  scope="colgroup"
                  colSpan={all}
                  className={`max-w-0 truncate p-0 pb-0.5 text-left align-bottom text-caption font-emphasis ${LINE}`}
                >
                  {inner.title}
                </th>
              </tr>
              <InnerRows
                inner={inner}
                columns={columns}
                row={row}
                say={say}
                mark={mark}
                wide={wide}
                placeOf={placeOf}
              />
            </>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

/** What is said of what is inside: how it changed or, with nothing to compare, its last figure. */
function innerColumns(columns: readonly Planned[], beside: boolean): (key: ColumnKey) => boolean {
  const moves = columns.some(({ key }) => key === "change" || key === "percent");
  const last = columns.at(-1)?.key;
  return (key) =>
    moves ? key === "change" || key === "percent" || (beside && key === "value") : key === last;
}

function InnerRows({
  inner: { lines, partOf, says },
  columns,
  row,
  say,
  mark,
  wide,
  placeOf,
  beside = false,
}: Pick<PartsTableProps, "columns" | "row" | "say" | "mark" | "wide" | "placeOf"> & {
  inner: InnerLines;
  beside?: boolean;
}) {
  const only = innerColumns(columns, beside);
  // The name takes the places nobody writes in before the first figure.
  const first = Math.max(
    0,
    columns.findIndex(({ key }) => only(key)),
  );
  return lines.map((one) => {
    const part = partOf(one);
    return (
      <tr
        key={one.key}
        data-wide={wide ? "" : undefined}
        data-inner={one.key}
        data-enter="column"
        data-enter-at={coordinate(part ? placeOf(part) : 1)}
        className={`${row.row} ${HOVER} ${ENDS}`}
      >
        <th scope="row" colSpan={first + 1} className={`${NAME} ${LINE}`}>
          <span className="flex min-w-0 items-center gap-2">
            {part ? mark(part) : null}
            <span className="min-w-0 truncate">
              {say.inner(one)}
              {says && part ? (
                <span className="ml-1.5 text-caption text-muted-foreground">{say.name(part)}</span>
              ) : null}
            </span>
          </span>
        </th>
        <Figures columns={columns.slice(first)} one={one} say={say} only={only} />
      </tr>
    );
  });
}

/** What is inside in a table of its own, beside that of the parts. */
export function InnerTable({
  inner,
  columns: every,
  row,
  say,
  mark,
  placeOf,
}: { inner: InnerLines } & Pick<PartsTableProps, "columns" | "row" | "say" | "mark" | "placeOf">) {
  const only = innerColumns(every, true);
  const columns = every
    .filter(({ key }) => only(key))
    .map((column, at, kept) => ({ ...column, joins: kept[at - 1]?.head === column.head }));
  return (
    <div className="min-h-0 min-w-0">
      <table className="w-full border-separate border-spacing-0 text-body [&_tbody>tr:last-child>*]:border-b-0">
        <thead>
          <Heads
            columns={columns}
            say={say}
            title={<span className="font-emphasis text-foreground">{inner.title}</span>}
            sorting={null}
            wide={false}
          />
        </thead>
        <tbody>
          <InnerRows
            inner={inner}
            columns={columns}
            row={row}
            say={say}
            mark={mark}
            placeOf={placeOf}
            wide={false}
            beside
          />
        </tbody>
      </table>
    </div>
  );
}
