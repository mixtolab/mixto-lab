/**
 * The table as a table (ADR 0191): fixed header, fixed first column, totals at the foot, and of the
 * rows only those seen plus a margin. What is not drawn is taken up by a spacer whose height comes
 * from the theme's row height: an empty drawing one row wide and `n` high. That way no measure is
 * written here and no `style` attribute is needed (ADR 0058 and 0186).
 */
import { Icon, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@mixto/ui";
import type { WidgetResult } from "@mixto/widgets";
import type { RowSelection } from "@mixto/widgets-kit/control";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
  Beside,
  CellContent,
  type CellContext,
  Drawn,
  hasBeside,
  headerIcon,
  RowCheck,
  type Selection,
  type Sum,
  SumContent,
  type TableColumn,
  UnderBar,
} from "./cell";
import { widestChanges } from "./facts";
import type { RowSpace, SortOf, Width } from "./options";
import { FIRST_PAINT_ROWS, type Group, rowWindow, type SortDirection } from "./rows";

/** What each column of a total or subtotal says, by the column key. */
export type Totals = ReadonlyMap<string, Sum>;

/** By which column the rows are sorted: by its key, since the same field may be in two of them. */
export interface SortedBy {
  readonly id: string;
  readonly direction: SortDirection;
  /** By its figure, or by how much it changed. */
  readonly of: SortOf;
}

/** A foot row: its name and what it says in each column that has a total. */
export interface TotalRow {
  readonly key: "picked" | "filtered" | "all";
  readonly label: string;
  readonly cells: Totals;
  /** Lets go of the rows it is of. */
  readonly onClear?: (() => void) | undefined;
}

export interface GroupView {
  readonly groups: readonly Group[];
  readonly open: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
  /** The group subtotals: those of the page or, with a filter, those of its rows in sight. */
  readonly subtotals: (group: Group) => Totals;
  /** The key column, to write the group name. */
  readonly keyColumn: TableColumn | null;
  readonly texts: {
    readonly open: (name: string) => string;
    readonly close: (name: string) => string;
    /** `null`: how many rows it has is not said. */
    readonly count: ((count: number) => string) | null;
  };
}

export interface GridProps {
  readonly label: string;
  /** The columns in sight, in order. */
  readonly cols: readonly TableColumn[];
  readonly rows: readonly (readonly unknown[])[];
  /** What is drawn in this stretch (`groupEntries`): rows and group headers. */
  readonly entries: ArrayLike<number>;
  /**
   * How many entries there are before this stretch and how many in total: to say which row each one
   * is.
   */
  readonly offset: number;
  readonly total: number;
  readonly groupView: GroupView | null;
  readonly sort: SortedBy | null;
  /** `null`: it cannot be sorted. */
  readonly onSort: ((column: TableColumn) => void) | null;
  /** Each column's name carries the icon of what it holds. */
  readonly headerIcons: boolean;
  /**
   * The foot rows (`totals` shape): with a filter, that of what is filtered and that of everything.
   */
  readonly totals: readonly TotalRow[];
  /** Only the visible rows are drawn, within an area with this maximum height. */
  readonly virtual: boolean;
  readonly heightClass: string;
  readonly pinFirst: boolean;
  readonly context: CellContext;
  /** `null`: no rows are chosen. */
  readonly selection: Selection | null;
  /** `null`: touching a row does nothing on the page. */
  readonly touch: RowSelection | null;
  /** Only lines between rows, a quiet header and higher rows. */
  readonly plain: boolean;
  /** `false`: only a screen reader says the names of the columns. */
  readonly showHeader: boolean;
  /** The total goes over the rows, and stays in sight with the names of the columns. */
  readonly totalsFirst: boolean;
  readonly rowSpace: RowSpace;
  /** Every other row carries a tint. */
  readonly striped: boolean;
  /**
   * Nothing goes below the table and it ends at its total: in a cell it reaches the bottom edge.
   */
  readonly flush: boolean;
}

/** The place of the column with that name in another result (totals, subtotals), or -1. */
export const sameName = (result: WidgetResult, col: TableColumn) =>
  result.columns.findIndex((column) => column.name === col.column.name);

/** The height of a row in pixels: the width of the test drawing, which measures one theme row. */
const unitOf = (probe: RefObject<SVGSVGElement | null>) =>
  probe.current?.getBoundingClientRect().width || 0;

/** Rows that are not drawn: a box `count` rows high, measured with the theme's row height. */
function Spacer({ count, span }: { count: number; span: number }) {
  if (count <= 0) return null;
  return (
    <tr aria-hidden data-spacer={count}>
      <td colSpan={span} className="p-0">
        <svg viewBox={`0 0 1 ${count}`} className="block w-(--mx-table-row-height)" />
      </td>
    </tr>
  );
}

/**
 * Without scroll anchoring (ADR 0191, point 1). On scrolling, the window of rows changes: the
 * spacer above grows and the one below shrinks. The browser, on its own, shifts the area so that
 * the element that was seen (the spacer below) stays where it was, and the area jumps to the end.
 * Measured in Chromium: without this row 50,000 ends up 2,199,472 px out of place.
 */
export const NO_SCROLL_ANCHOR = "[overflow-anchor:none]";

const PINNED_BODY = "sticky left-0 bg-card";
const PINNED_CHOSEN = "sticky left-0 bg-accent";
/** The row the page shows today: the tint of what is chosen, opaque in the column that stays. */
const PINNED_SHOWN = "sticky left-0 bg-card bg-linear-to-r from-primary/5 to-primary/5";
const SHOWN = "bg-primary/5";
const STRIPE = "bg-muted/50";
/** The same tint, opaque in the column that stays. */
const PINNED_STRIPE = "sticky left-0 bg-card bg-linear-to-r from-muted/50 to-muted/50";
/** A thin line between columns, as in the approved sample (ADR 0296). */
const COLUMN_LINES =
  "[&_td:not([data-figure])]:border-r-(length:--mx-border-thin) [&_th]:border-r-(length:--mx-border-thin) [&_td:last-child]:border-r-0 [&_th:last-child]:border-r-0";
/** The higher rows of the quiet look. */
const PLAIN_ROWS = "[--mx-table-row-height:calc(var(--spacing)*11.5)]";
/** Without a header it is a list, and its rows go closer. */
const PLAIN_LIST = "[--mx-table-row-height:calc(var(--spacing)*10)]";
/** The room somebody chose for the rows, over that of the look. */
const ROWS: Readonly<Record<RowSpace, string>> = {
  auto: "",
  // A step under a grid where data is worked on: lower than the row of the theme, whatever it is.
  tight: "[--mx-table-row-height:calc(var(--mx-data-row-height)-var(--spacing))]",
  loose: "[--mx-table-row-height:calc(var(--spacing)*14)]",
};
/**
 * The width somebody chose for a column. What is written is cut with an ellipsis; a figure never is,
 * because half of it is another one: for a number it is only the least it takes.
 */
const WIDTH: Readonly<Record<Width, { readonly words: string; readonly figures: string } | null>> =
  {
    auto: null,
    narrow: { words: "w-24", figures: "min-w-16" },
    medium: { words: "w-44", figures: "min-w-32" },
    wide: { words: "w-80", figures: "min-w-52" },
  };
const PINNED_HEAD = "sticky left-0 bg-table-header";
const PINNED_FOOT = "sticky left-0 bg-muted";

const GROUP_TOGGLE = "inline-flex h-(--mx-table-row-height) items-center gap-2 font-strong";

/**
 * The header of a group: its name, how many rows it has and the button that opens or closes it.
 * `still` draws it without a button, for the row that only fixes the column width.
 */
export function GroupToggle({
  view,
  group,
  still = false,
}: {
  view: GroupView;
  group: Group;
  still?: boolean;
}): ReactNode {
  const open = view.open.has(group.key);
  const name = view.keyColumn ? view.keyColumn.write(group.value) : String(group.value ?? "");
  const Box = still ? "span" : "button";
  return (
    <Box
      {...(still
        ? {}
        : {
            type: "button" as const,
            "aria-expanded": open,
            "aria-label": open ? view.texts.close(name) : view.texts.open(name),
            onClick: () => view.onToggle(group.key),
          })}
      className={GROUP_TOGGLE}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 14 14"
        className="size-3 shrink-0 fill-none stroke-current stroke-(length:--mx-stroke-icon)"
      >
        <path
          d={open ? "M3 5l4 4 4-4" : "M5 3l4 4-4 4"}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {name}
      {view.texts.count === null ? null : (
        <span className="numeric text-caption font-regular text-muted-foreground">
          {view.texts.count(group.rows.length)}
        </span>
      )}
    </Box>
  );
}

/** What a cell has, in the width of its column. */
function InWidth({
  col,
  value,
  children,
}: {
  col: TableColumn;
  value: unknown;
  children: ReactNode;
}): ReactNode {
  const width = WIDTH[col.own.width];
  if (width === null) return children;
  return col.end ? (
    <span className={`inline-block ${width.figures}`}>{children}</span>
  ) : (
    <span
      className={`inline-block max-w-full truncate align-middle ${width.words}`}
      title={col.write(value)}
    >
      {children}
    </span>
  );
}

export function Grid({
  label,
  cols,
  rows,
  entries,
  offset,
  total,
  groupView,
  sort,
  onSort,
  headerIcons,
  totals,
  virtual,
  heightClass,
  pinFirst,
  context,
  selection,
  touch,
  plain,
  showHeader,
  totalsFirst,
  rowSpace,
  striped,
  flush,
}: GridProps) {
  const viewport = useRef<HTMLElement | null>(null);
  const probe = useRef<SVGSVGElement | null>(null);
  const [first, setFirst] = useState(0);
  const [visible, setVisible] = useState(FIRST_PAINT_ROWS);

  useEffect(() => {
    const element = viewport.current;
    if (!element || !virtual) return;
    const measure = () => {
      const height = unitOf(probe);
      if (height > 0) setVisible(Math.ceil(element.clientHeight / height));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [virtual]);

  const count = entries.length;
  const shown = virtual ? rowWindow(count, first, visible) : { start: 0, end: count };
  /**
   * A figure and its change have a cell each, so that in all the rows, and in the total, one goes under the
   * other: in a single cell each row would share its room by how long its own change is. The first
   * column does not: it has the checkbox, and it is the one that stays in sight.
   */
  const split = (col: TableColumn, c: number) => c > 0 && hasBeside(col);
  const span = Math.max(1, cols.length + cols.filter(split).length);
  const changes = useMemo(
    () => new Map(cols.filter(hasBeside).map((col) => [col.id, widestChanges(col, rows)])),
    [cols, rows],
  );
  const align = (col: TableColumn) => (col.end ? "text-right" : "text-left");
  const sortOf = (col: TableColumn) => (sort?.id === col.id ? sort.direction : ("none" as const));

  /** What a total says in a column, or nothing if it has none there. */
  const sumOf = (cells: Totals, col: TableColumn): ReactNode => {
    const sum = cells.get(col.id);
    return sum === undefined ? null : (
      <UnderBar col={col}>
        <SumContent col={col} sum={sum} context={context} />
      </UnderBar>
    );
  };
  /** How much that total changed, in the cell of the changes. */
  const changeOf = (cells: Totals, col: TableColumn): ReactNode => {
    const sum = cells.get(col.id);
    return sum === undefined || !("text" in sum) || sum.before === undefined ? null : (
      <Beside col={col} value={sum.value} previous={sum.before} context={context} />
    );
  };
  /** The cell of a figure and, if it has one apart, that of its change. */
  const cellsOf = (
    col: TableColumn,
    c: number,
    { numeric, className, figure }: { numeric: boolean; className: string; figure: ReactNode },
    change: () => ReactNode,
  ): ReactNode[] => {
    const apart = split(col, c);
    return [
      <TableCell
        key={col.id}
        numeric={numeric}
        {...(apart ? { "data-figure": "" } : {})}
        className={`${className} ${apart ? "pr-0" : ""}`}
      >
        {figure}
      </TableCell>,
      ...(apart
        ? [
            <TableCell key={`${col.id}:change`} numeric className={`${className} pl-3 text-right`}>
              {change()}
            </TableCell>,
          ]
        : []),
    ];
  };

  const body: ReactNode[] = [];
  for (let i = shown.start; i < shown.end; i += 1) {
    const entry = entries[i] ?? 0;
    const index = offset + i + 2 + (totalsFirst ? totals.length : 0);
    if (entry < 0) {
      const group = groupView?.groups[-entry - 1];
      if (!group || !groupView) continue;
      const summary = groupView.subtotals(group);
      body.push(
        <TableRow
          key={`g:${group.key}`}
          aria-rowindex={index}
          data-group={String(group.value ?? "")}
          data-enter="row"
        >
          {cols.flatMap((col, c) =>
            cellsOf(
              col,
              c,
              {
                numeric: c > 0 && col.end,
                className: `whitespace-nowrap py-0 ${c === 0 && pinFirst ? PINNED_BODY : ""}`,
                figure:
                  c === 0 ? (
                    <GroupToggle view={groupView} group={group} />
                  ) : summary.has(col.id) ? (
                    <span className="font-strong">{sumOf(summary, col)}</span>
                  ) : null,
              },
              () => changeOf(summary, col),
            ),
          )}
        </TableRow>,
      );
      continue;
    }
    const row = rows[entry];
    if (!row) continue;
    const shownToday = touch?.isChosen(row) ?? false;
    const chosen = selection?.rows.has(entry) ?? false;
    const pinned = chosen
      ? PINNED_CHOSEN
      : shownToday
        ? PINNED_SHOWN
        : `${striped && (offset + i) % 2 === 1 ? PINNED_STRIPE : PINNED_BODY} ${touch ? "group-hover/row:bg-accent" : ""}`;
    const tint = striped && !chosen && !shownToday && (offset + i) % 2 === 1 ? STRIPE : "";
    body.push(
      <TableRow
        key={entry}
        aria-rowindex={index}
        data-row={entry}
        data-enter="row"
        {...(selection ? { selected: chosen } : {})}
        {...(touch
          ? {
              onClick: () => touch.pick(entry),
              "data-shown": shownToday || undefined,
              className: `${TOUCHED} ${tint} ${shownToday ? SHOWN : "hover:bg-accent"}`,
            }
          : { className: tint })}
      >
        {cols.flatMap((col, c) =>
          cellsOf(
            col,
            c,
            {
              numeric: col.end,
              className: `whitespace-nowrap py-0 ${c === 0 && pinFirst ? pinned : ""} ${c === 0 && !showHeader ? "w-full" : ""} ${plain ? quiet(col, c, cols.length) : ""}`,
              figure:
                c === 0 && selection ? (
                  <span className={`flex items-center gap-2 ${groupView ? "pl-5" : ""}`}>
                    <RowCheck
                      inRow
                      label={selection.labels.row(col.write(row[col.at]))}
                      checked={chosen}
                      onChange={() => selection.onToggle(entry)}
                    />
                    {/* A number column stays aligned to the right, with the checkbox on the left. */}
                    <span className={col.end ? "ml-auto" : "min-w-0"}>
                      <InWidth col={col} value={row[col.at]}>
                        <CellContent col={col} row={row} index={entry} context={context} />
                      </InWidth>
                    </span>
                  </span>
                ) : c === 0 && groupView ? (
                  // Under its group, the row goes one step in.
                  <span className="block pl-5">
                    <InWidth col={col} value={row[col.at]}>
                      <CellContent col={col} row={row} index={entry} context={context} />
                    </InWidth>
                  </span>
                ) : (
                  <Touchable touch={c === 0 ? touch : null} chosen={shownToday}>
                    <InWidth col={col} value={row[col.at]}>
                      {split(col, c) ? (
                        <Drawn col={col} row={row} index={entry} context={context} />
                      ) : (
                        <CellContent col={col} row={row} index={entry} context={context} />
                      )}
                    </InWidth>
                  </Touchable>
                ),
            },
            () => (
              <Beside
                col={col}
                value={row[col.at]}
                previous={col.previous?.(entry)}
                context={context}
              />
            ),
          ),
        )}
      </TableRow>,
    );
  }

  const sums = totals.map((line, i) => (
    <tr
      key={line.key}
      data-total={line.key}
      aria-rowindex={totalsFirst ? 2 + i : total + 2 + i}
      className={`h-(--mx-table-row-height) ${totalsFirst ? "bg-muted text-foreground" : ""} ${i === 0 ? "font-strong" : "text-muted-foreground"}`}
    >
      {cols.flatMap((col, c) =>
        cellsOf(
          col,
          c,
          {
            numeric: col.end && line.cells.has(col.id),
            className: `whitespace-nowrap py-0 ${align(col)} ${c === 0 && pinFirst ? PINNED_FOOT : ""}`,
            figure: (
              <>
                {c === 0 && totals.length > 1 && line.cells.has(col.id) ? (
                  // With two totals, the name is not lost if the first column also adds.
                  <span className="mr-2 text-caption">{line.label}</span>
                ) : null}
                {sumOf(line.cells, col) ?? (c === 0 ? line.label : null)}
              </>
            ),
          },
          () => changeOf(line.cells, col),
        ),
      )}
    </tr>
  ));
  const zone = (
    <section
      ref={viewport}
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a box with scrolling is operated with the keyboard
      tabIndex={0}
      data-virtual={virtual || undefined}
      onScroll={
        virtual
          ? (event) => {
              const height = unitOf(probe);
              if (height > 0) setFirst(Math.floor(event.currentTarget.scrollTop / height));
            }
          : undefined
      }
      // Inside a cell the table goes edge to edge, like the card that carries it.
      className={`relative min-w-0 overflow-auto ${plain && !showHeader ? "border-t-(length:--mx-border-thin)" : plain ? "" : "border-y-(length:--mx-border-thin)"} [&_td:first-child]:pl-card [&_td:last-child]:pr-card [&_th:first-child]:pl-card [&_th:last-child]:pr-card ${
        virtual
          ? `${heightClass} ${NO_SCROLL_ANCHOR} in-data-mx-cell:absolute in-data-mx-cell:inset-x-0 in-data-mx-cell:top-0 in-data-mx-cell:max-h-whole-rows`
          : ""
      } ${flush ? "in-data-mx-cell:rounded-b-theme-large in-data-mx-cell:border-b-0" : ""}`}
    >
      <svg
        ref={probe}
        aria-hidden="true"
        viewBox="0 0 1 1"
        className="pointer-events-none invisible absolute w-(--mx-table-row-height)"
      />
      <table
        aria-rowcount={total + 1 + totals.length}
        className={`w-full border-collapse text-body ${plain ? "" : COLUMN_LINES}`}
      >
        <TableHead
          className={`sticky top-0 layer-sticky ${plain ? "bg-card text-muted-foreground" : ""} ${plain && showHeader ? "border-b-(length:--mx-border-thin)" : ""}`}
        >
          <tr
            aria-rowindex={1}
            className={showHeader ? (plain ? "h-8" : "h-(--mx-table-row-height)") : ""}
          >
            {cols.map((col, c) => (
              <TableHeader
                key={col.id}
                numeric={col.end}
                {...(split(col, c) ? { colSpan: 2 } : {})}
                {...(onSort && showHeader
                  ? { sort: sortOf(col), onSort: () => onSort(col), quiet: true }
                  : {})}
                {...(c === 0 && selection
                  ? {
                      lead: (
                        <RowCheck
                          inRow
                          label={selection.labels.all}
                          checked={selection.all === "all"}
                          indeterminate={selection.all === "some"}
                          onChange={selection.onToggleAll}
                        />
                      ),
                    }
                  : {})}
                className={`${c === 0 && pinFirst ? (plain ? PINNED_BODY : PINNED_HEAD) : ""} ${plain ? narrow(col) : ""}`}
              >
                {!showHeader ? (
                  <span className="sr-only">{col.label}</span>
                ) : headerIcons ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Icon name={headerIcon(col)} className="size-3.5 text-muted-foreground" />
                    {col.label}
                  </span>
                ) : (
                  col.label
                )}
              </TableHeader>
            ))}
          </tr>
          {totalsFirst ? sums : null}
          {/* The rows that fix the width of each column: without height and out of reading. With
              them the column measures the same whichever row is drawn. */}
          <tr aria-hidden data-sizer="">
            {cols.flatMap((col, c) =>
              cellsOf(
                col,
                c,
                {
                  numeric: col.end,
                  // The first column keeps the place of the checkbox.
                  className: `py-0 ${plain ? narrow(col) : ""} ${c === 0 ? stepOf(selection !== null, groupView !== null) : ""}`,
                  figure: (
                    <>
                      {[...new Set([col.stats.widestNumber, col.stats.longestText])]
                        .filter((at) => at >= 0)
                        .map((at) => (
                          <div key={at} className={UNSEEN}>
                            <InWidth col={col} value={null}>
                              {split(col, c) ? (
                                <Drawn
                                  col={col}
                                  row={rows[at] ?? []}
                                  index={at}
                                  context={context}
                                  still
                                />
                              ) : (
                                <CellContent
                                  col={col}
                                  row={rows[at] ?? []}
                                  index={at}
                                  context={context}
                                  still
                                />
                              )}
                            </InWidth>
                          </div>
                        ))}
                      {c === 0 && groupView
                        ? widestGroup(groupView.groups).map((group) => (
                            <div key={group.key} className={UNSEEN}>
                              <GroupToggle view={groupView} group={group} still />
                            </div>
                          ))
                        : null}
                    </>
                  ),
                },
                () =>
                  (changes.get(col.id) ?? []).map((at) => (
                    <div key={at} className={UNSEEN}>
                      <Beside
                        col={col}
                        value={rows[at]?.[col.at]}
                        previous={col.previous?.(at)}
                        context={context}
                      />
                    </div>
                  )),
              ),
            )}
          </tr>
        </TableHead>
        <TableBody>
          <Spacer count={shown.start} span={span} />
          {body}
          <Spacer count={count - shown.end} span={span} />
        </TableBody>
        {totals.length > 0 && !totalsFirst ? (
          <tfoot className="sticky bottom-0 layer-sticky border-t-(length:--mx-border-thick) bg-muted text-foreground">
            {sums}
          </tfoot>
        ) : null}
      </table>
    </section>
  );
  // In a grid cell, the area takes the spare height, in whole rows; outside a cell the maximum
  // height of the `height` option holds. Right under the header of a panel, the line of the panel is
  // that of the table: it is the third piece when nothing in sight goes before (the width probe,
  // which takes up one gap, and the status are always there).
  return (
    <div
      className={`min-w-0 in-data-mx-cell:-mx-card in-data-mx-under-header:nth-3:-mt-[calc(var(--mx-card-padding)+--spacing(3))] in-data-mx-under-header:nth-3:*:border-t-0 ${plain ? "@container" : ""} ${rowSpace !== "auto" ? ROWS[rowSpace] : plain ? (showHeader ? PLAIN_ROWS : PLAIN_LIST) : ""} ${flush ? "in-data-mx-cell:-mb-card" : ""} ${
        virtual
          ? "in-data-mx-cell:relative in-data-mx-cell:min-h-48 in-data-mx-cell:grow in-data-mx-cell:basis-0"
          : ""
      }`}
    >
      {zone}
    </div>
  );
}

/**
 * In the quiet look only the name and the last figure go in the color of the text; what is between
 * them is support.
 */
const quiet = (col: TableColumn, at: number, count: number) =>
  `${at > 0 && at < count - 1 ? "text-muted-foreground" : ""} ${narrow(col)}`;
/** What gives way when the card is narrow, before the table scrolls sideways: the row over time. */
const narrow = (col: TableColumn) =>
  col.own.display === "balance" ? "hidden @cell-xl:table-cell" : "";

const TOUCHED = "group/row cursor-pointer motion-colors";

/**
 * The first cell of a row that can be touched: the whole row answers to the pointer, and this is the
 * button of whoever uses the keyboard. Its click is that of the row.
 */
function Touchable({
  touch,
  chosen,
  children,
}: {
  touch: RowSelection | null;
  chosen: boolean;
  children: ReactNode;
}) {
  if (touch === null) return children;
  return (
    <button
      type="button"
      aria-pressed={chosen}
      className="m-0 cursor-pointer appearance-none rounded-theme border-0 bg-transparent p-0 text-left text-inherit"
    >
      {children}
    </button>
  );
}

/** What only fixes the width of its column. */
const UNSEEN = "invisible h-0 overflow-hidden whitespace-nowrap";
/** How far in the first column starts, for what goes before its text. */
const stepOf = (chosen: boolean, grouped: boolean) =>
  chosen ? (grouped ? "[&>div]:pl-12" : "[&>div]:pl-7") : grouped ? "[&>div]:pl-5" : "";

/** The group with the longest name: its header fixes the width of the first column. */
function widestGroup(groups: readonly Group[]): Group[] {
  let widest: Group | undefined;
  for (const group of groups) {
    if (!widest || group.key.length > widest.key.length) widest = group;
  }
  return widest ? [widest] : [];
}
