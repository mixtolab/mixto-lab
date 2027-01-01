import { buttonClass, ChoiceMenu, chipClass, Icon, Pagination, SearchField } from "@mixto/ui";
import type { WidgetColumn, WidgetData, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { CellAside } from "@mixto/widgets-kit/cell-head";
import { CheckMenu } from "@mixto/widgets-kit/check-menu";
import { ComparisonNote } from "@mixto/widgets-kit/comparison-note";
import { rowSelection } from "@mixto/widgets-kit/control";
import {
  comparedValue,
  comparisonPending,
  writers as makeWriters,
  oneForm,
  slotIndex,
} from "@mixto/widgets-kit/numbers";
import { partKey } from "@mixto/widgets-kit/parts";
import { MAX_TREND_POINTS } from "@mixto/widgets-kit/spark";
import { useTranslations } from "next-intl";
import {
  type ReactNode,
  useDeferredValue,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Cards } from "./cards";
import type { CellContext, Selection, Sum, TableColumn } from "./cell";
import { type ColumnFilter, type Filter, isActive, matching } from "./filter";
import { Grid, type GroupView, type SortedBy, sameName, type TotalRow, type Totals } from "./grid";
import { DEFAULT_COLUMN, type Height, readOptions, type TableOptions } from "./options";
import {
  columnStats,
  combineOf,
  combineRows,
  type Group,
  groupEntries,
  groupRows,
  isNumeric,
  MAX_WINDOW_ROWS,
  numeric,
  pageSlice,
  type SortDirection,
  sortLocaleOf,
  sortRows,
  viewRows,
} from "./rows";
import { isSaidOfAll, otherTotal, saidOf } from "./said";
import { FilterRow, SelectionBar, ViewTabs } from "./toolbar";

/** The maximum height of the scrolling area, in the theme's space unit. */
const HEIGHT: Readonly<Record<Height, string>> = {
  short: "max-h-64",
  medium: "max-h-96",
  tall: "max-h-144",
};

/** With which shape counts (rows, pages) are written: an integer. */
const COUNT: WidgetColumn = { name: "", type: "integer", role: null };
/** A column with what each row says against its comparison, to sort by it. */
const FIGURES: WidgetColumn = { name: "", type: "float", role: null };

/** What is drawn instead of a figure does not go on the right. */
const DRAWN: ReadonlySet<string> = new Set(["link", "trend", "balance"]);

const NO_ROWS: readonly (readonly unknown[])[] = [];
const NONE: ReadonlySet<number> = new Set();

const named =
  (write: (value: unknown) => string, emptyText: string) =>
  (value: unknown): string =>
    value === "" ? emptyText : write(value);

/** The columns of the `columns` slot, with their settings and what is known of their values. */
function columnsOf(
  data: WidgetData | null,
  chosen: TableOptions,
  write: ReturnType<typeof makeWriters>,
  emptyText: string,
): TableColumn[] {
  if (!data) return [];
  const main = data.main;
  // The same field may be twice in the slot: each column has its own key.
  const seen = new Map<string, number>();
  // The bar goes in a single column: the first measure that was not asked for another form.
  let barred = false;
  return (main.slots.columns ?? []).flatMap((name, position) => {
    const times = (seen.get(name) ?? 0) + 1;
    seen.set(name, times);
    const at = slotIndex(main, "columns", position);
    const column = main.columns[at];
    if (!column) return [];
    const given = chosen.columns[position] ?? DEFAULT_COLUMN;
    const figure = column.role === "measure" && isNumeric(column);
    const bar = chosen.bars && !barred && given.display === "auto" && figure;
    // Asked for without its bar, the bar does not go to the next one in its place.
    if (bar || (figure && given.display === "plain")) barred = true;
    const own = bar ? { ...given, display: "bar" as const } : given;
    const previous =
      chosen.showChange && comparedValue(main, 0, name) !== undefined
        ? (index: number) => comparedValue(main, index, name)
        : null;
    const againstAt = own.against === null ? -1 : slotIndex(main, "against", own.against);
    const toneAt = own.toneBy === null ? at : slotIndex(main, "columns", own.toneBy);
    const form = {
      format: own.format,
      decimals: own.decimals,
      abbreviate: chosen.abbreviate,
    };
    const asNumber =
      isNumeric(column) &&
      !DRAWN.has(own.display) &&
      !(chosen.look === "plain" && (own.display === "status" || own.display === "progress"));
    // An empty text says so, apart from a missing value (ADR 0324): in the cell, the group,
    // the filter list and the search.
    const written = named(
      write.value(
        column,
        chosen.look === "plain"
          ? oneForm(
              form,
              main.rows.map((row) => row[at]),
            )
          : form,
        own.signed,
      ),
      emptyText,
    );
    const said = saidOf(own, column, main.columns[againstAt], form, write, written);
    return [
      {
        id: `${name}:${times}`,
        at,
        place: position,
        column,
        own,
        label: own.label || column.label || name,
        end: own.align === "end" || (own.align === "auto" && asNumber),
        write: written,
        said,
        words: (row) => {
          const value = written(row[at]);
          if (said === null) return value;
          const text = said.text(row[at], row[againstAt]);
          // Beside a progress, a screen reader also hears the value.
          return own.display === "progress" ? `${text} ${value}` : text;
        },
        toneAt,
        stats: columnStats(main.rows, at, isNumeric(column)),
        againstAt,
        againstColumn: main.columns[againstAt],
        previous,
      },
    ];
  });
}

/** The order of some rows by what a column says of each one, which may not be its value. */
function sortedBy(
  { column, said }: TableColumn,
  rows: readonly (readonly unknown[])[],
  at: number,
  otherAt: number,
  { direction }: SortedBy,
  locale: string,
): Uint32Array {
  return said === null
    ? sortRows(rows, column, { column: at, direction }, locale)
    : sortRows(
        rows.map((row) => [said.figure(row[at], row[otherAt])]),
        FIGURES,
        { column: 0, direction },
        locale,
      );
}

/** The rows a total is of, to work out from them what it did not bring; `null`: not all are here. */
type TotalOf = Parameters<typeof otherTotal>[4];

/**
 * What a total says in a column: what its rows say, but of all of them together (ADR 0400). The
 * change of a total is that of what it gathers, and never the sum that is compared.
 */
function sumOf(
  col: TableColumn,
  value: unknown,
  agg: WidgetColumn["agg"],
  result: WidgetResult,
  row: readonly unknown[] | null,
  of: TotalOf,
  unknown: string,
): Sum {
  const { own, said, againstColumn: column, againstAt } = col;
  if (said === null || !isSaidOfAll(own, agg)) return { text: col.write(value) };
  const other = column && otherTotal(result, row, { column, at: againstAt }, agg, of);
  if (column && other === undefined) return { text: unknown };
  return own.display === "change" ? { value, other } : { text: said.text(value, other) };
}

/** What the row `row` of a server total or subtotal says in each column that has one. */
function serverCells(
  cols: readonly TableColumn[],
  result: WidgetResult,
  row: readonly unknown[] | undefined,
  of: TotalOf,
  unknown: string,
): Totals {
  const cells = new Map<string, Sum>();
  if (!row) return cells;
  for (const col of cols) {
    const at = col.own.total ? sameName(result, col) : -1;
    if (at < 0) continue;
    cells.set(col.id, sumOf(col, row[at], result.columns[at]?.agg, result, row, of, unknown));
  }
  return cells;
}

/**
 * The total of some rows, calculated here (ADR 0243), in the columns that have a server total.
 * Where it cannot be done (an average, a covered column, something that is not a number) it says
 * `unknown`: nothing is invented. `null` if it cannot be done in any.
 */
function ownCells(
  cols: readonly TableColumn[],
  server: WidgetResult,
  rows: readonly (readonly unknown[])[],
  among: Uint32Array | null,
  mask: Uint8Array | null,
  unknown: string,
): Totals | null {
  const cells = new Map<string, Sum>();
  let some = false;
  for (const col of cols) {
    const at = col.own.total ? sameName(server, col) : -1;
    if (at < 0) continue;
    const how = col.column.masked ? null : combineOf(server.columns[at]?.agg, col.column.agg);
    const value = how === null ? undefined : combineRows(rows, col.at, how, among, mask);
    if (value !== undefined) some = true;
    const of = { all: rows, among, mask };
    cells.set(
      col.id,
      value === undefined
        ? { text: unknown }
        : sumOf(col, value, server.columns[at]?.agg, server, null, of, unknown),
    );
  }
  return some ? cells : null;
}

/** The sparkline values of each row (`trend` shape), by their key and in date order. */
function trendsOf(data: WidgetData | null): {
  trends: Map<string, number[]> | null;
  keyAt: number;
  max: number;
} {
  const nothing = { trends: null, keyAt: -1, max: 0 };
  const result = data?.extra.trend;
  if (!data || !result) return nothing;
  const keyAt = slotIndex(result, "key");
  const axisAt = slotIndex(result, "axis");
  const valueAt = slotIndex(result, "values");
  const keyName = result.slots.key?.[0];
  const mainKeyAt = data.main.columns.findIndex((column) => column.name === keyName);
  if (keyAt < 0 || axisAt < 0 || valueAt < 0 || mainKeyAt < 0) return nothing;
  const ordered = [...result.rows].sort((a, b) => {
    const x = String(a[axisAt]);
    const y = String(b[axisAt]);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const trends = new Map<string, number[]>();
  for (const row of ordered) {
    const value = numeric(row[valueAt]);
    if (Number.isNaN(value)) continue;
    const key = partKey(row[keyAt]);
    const list = trends.get(key);
    if (list) list.push(value);
    else trends.set(key, [value]);
  }
  // A sparkline draws at most the points of a year: the newest ones.
  for (const [key, list] of trends) {
    if (list.length > MAX_TREND_POINTS) trends.set(key, list.slice(-MAX_TREND_POINTS));
  }
  let max = 0;
  for (const list of trends.values()) {
    for (const value of list) max = Math.max(max, Math.abs(value));
  }
  return { trends, keyAt: mainKeyAt, max };
}

/**
 * The table (ADR 0191 and 0241). Sorting, changing page, opening a group, choosing columns,
 * searching, filtering and choosing rows belong to whoever looks and live here; the data, its
 * totals and its subtotals arrive already calculated from the server, and here they are only placed
 * and written with the format function. States are drawn by the viewer.
 */
export default function Table({ data, format, options, interactions }: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.table");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  const count = useMemo(() => write.of(COUNT), [write]);
  const emptyText = shared("emptyText");
  const all = useMemo(
    () => columnsOf(data, chosen, write, emptyText),
    [data, chosen, write, emptyText],
  );
  const trend = useMemo(() => trendsOf(data), [data]);

  /** The order whoever looks asked for; `undefined`: nothing yet, and that of the page holds. */
  const [sortByViewer, setSort] = useState<SortedBy | null | undefined>(undefined);
  const [page, setPage] = useState(1);
  /** What whoever looks changed with respect to what the page brings; `null`: nothing yet. */
  const [hiddenByViewer, setHidden] = useState<ReadonlySet<string> | null>(null);
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  /** The groups whoever looks closed while searching or filtering: there they all start open. */
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState("");
  const search = useDeferredValue(query);
  const [filters, setFilters] = useState<ReadonlyMap<string, Filter>>(new Map());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  /**
   * The chosen rows, and whether only they are seen, hold for the rows they were chosen with: if
   * others arrive, everything is released together. With none chosen, «only the chosen ones» does
   * not remain either.
   */
  const [picked, setPicked] = useState<{
    rows: unknown;
    set: ReadonlySet<number>;
    only: boolean;
  }>({ rows: null, set: NONE, only: false });
  const root = useRef<HTMLDivElement | null>(null);
  /** Which of the views of the page is seen. */
  const [viewAt, setViewAt] = useState(0);
  /** It changes with each search or filter: the table goes back to the top. */
  const [revision, setRevision] = useState(0);
  /** Is the screen wider than a phone? The theme says it, through a class; here it is read. */
  const [wide, setWide] = useState(true);
  const wideProbe = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const read = () => setWide(wideProbe.current ? wideProbe.current.offsetParent !== null : true);
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);

  const rows = data?.main.rows ?? NO_ROWS;
  const sort = useMemo<SortedBy | null>(() => {
    if (sortByViewer !== undefined) return sortByViewer;
    const first = all.find((col) => col.place === chosen.sortBy);
    return first ? { id: first.id, direction: chosen.sortDirection } : null;
  }, [sortByViewer, all, chosen.sortBy, chosen.sortDirection]);
  const sortLocale = sortLocaleOf(format.environment);
  const hidden = useMemo(
    () => hiddenByViewer ?? new Set(all.filter((col) => col.own.hidden).map((col) => col.id)),
    [hiddenByViewer, all],
  );
  const cols = useMemo(() => all.filter((col) => !hidden.has(col.id)), [all, hidden]);
  const sortColumn = sort === null ? undefined : all.find((col) => col.id === sort.id);

  const selected = chosen.selectable && picked.rows === rows ? picked.set : NONE;
  const views = useMemo(() => {
    if (!data) return [];
    return chosen.views.flatMap((view) => {
      const at = slotIndex(data.main, "columns", view.column);
      // One that looks at a column the table no longer has is not offered.
      return at < 0 ? [] : [{ label: view.label, rows: viewRows(rows, at, view) }];
    });
  }, [data, rows, chosen.views]);
  const viewed = views[viewAt]?.rows ?? views[0]?.rows ?? null;
  const onlyPicked = picked.only && selected.size > 0 ? selected : null;
  const only = useMemo(
    () =>
      viewed && onlyPicked
        ? new Set([...onlyPicked].filter((row) => viewed.has(row)))
        : (viewed ?? onlyPicked),
    [viewed, onlyPicked],
  );
  /** The columns read as text: searching and filtering are done on them. */
  const readable = useMemo(() => cols.filter((col) => col.own.display !== "trend"), [cols]);
  const filterable = useMemo(
    () => (chosen.columnFilters ? readable.filter((col) => col.own.display !== "change") : []),
    [readable, chosen.columnFilters],
  );
  const applied = useMemo<readonly ColumnFilter[]>(
    () =>
      filterable.flatMap((col) => {
        const filter = filters.get(col.id);
        if (!filter || !isActive(filter)) return [];
        const percent = write.isPercent(col.column, {
          format: col.own.format,
          decimals: col.own.decimals,
          abbreviate: chosen.abbreviate,
        });
        const { at, write: written, said, againstAt } = col;
        // What is typed is what the column says: a progress goes in percent, like its cells.
        return said
          ? [
              {
                at,
                write: written,
                filter,
                scale: 100,
                figure: (row: readonly unknown[]) => said.figure(row[at], row[againstAt]),
              },
            ]
          : [{ at, write: written, filter, scale: percent ? 100 : 1 }];
      }),
    [filterable, filters, write, chosen.abbreviate],
  );
  const grouping = useMemo(() => {
    const summary = data?.extra.groups;
    if (!data || !summary) return null;
    const summaryKeyAt = slotIndex(summary, "key");
    const keyName = summary.slots.key?.[0];
    const keyAt = data.main.columns.findIndex((column) => column.name === keyName);
    if (summaryKeyAt < 0 || keyAt < 0) return null;
    return { summary, keyAt, groups: groupRows(data.main.rows, keyAt, summary, summaryKeyAt) };
  }, [data]);

  /**
   * Where the search box looks: what is seen, and the name of each group even if its column is not.
   */
  const searched = useMemo(() => {
    const key = grouping ? all.find((col) => col.at === grouping.keyAt) : undefined;
    return key && !readable.some((col) => col.at === key.at) ? [...readable, key] : readable;
  }, [grouping, all, readable]);
  /**
   * What is written of each row, which the search box keeps saving. It holds for these rows and
   * columns.
   */
  const written = useMemo(
    () => new Array<string | undefined>(searched.length === 0 ? 0 : rows.length),
    [rows, searched],
  );
  const terms = chosen.search ? search : "";
  const matched = useMemo(
    () =>
      matching(rows, {
        filters: applied,
        search: terms,
        columns: searched,
        only,
        // Without accents or case according to the workspace language, like the order.
        locale: sortLocale,
        written,
      }),
    [rows, applied, terms, searched, only, sortLocale, written],
  );
  const mask = matched?.mask ?? null;

  /** The order of all the rows, or `null` if they go as they arrived. */
  const order = useMemo(
    () =>
      sort && sortColumn
        ? sortedBy(sortColumn, rows, sortColumn.at, sortColumn.againstAt, sort, sortLocale)
        : null,
    [rows, sort, sortColumn, sortLocale],
  );

  /** The groups with the rows that are seen; the one left with none is not drawn. */
  const groups = useMemo(() => {
    if (!grouping) return [];
    if (!mask) return grouping.groups;
    return grouping.groups.flatMap((group) => {
      const seen = group.rows.filter((row) => mask[row] === 1);
      return seen.length > 0 ? [{ ...group, rows: seen }] : [];
    });
  }, [grouping, mask]);

  const open = useMemo(
    () =>
      new Set(
        groups
          .map((group) => group.key)
          // What whoever looks touched is the opposite of how the groups start.
          .filter((key) => (mask ? !folded.has(key) : toggled.has(key) !== chosen.expanded)),
      ),
    [groups, mask, folded, toggled, chosen.expanded],
  );

  const entries = useMemo<
    ArrayLike<number> & { subarray(a: number, b: number): ArrayLike<number> }
  >(() => {
    if (!grouping) {
      const every = order ?? Uint32Array.from({ length: rows.length }, (_, i) => i);
      return mask ? every.filter((row) => mask[row] === 1) : every;
    }
    const { summary } = grouping;
    let groupOrder = groups.map((_, g) => g);
    let within = (list: Uint32Array) => list;
    if (sort && sortColumn && order) {
      // Groups are sorted by their subtotal of that column, if the `groups` shape brings it.
      const at = sameName(summary, sortColumn);
      const other = sortColumn.againstColumn?.name;
      const otherAt = summary.columns.findIndex((column) => column.name === other);
      if (at >= 0 && (sortColumn.said === null || other === undefined || otherAt >= 0)) {
        const bySummary = sortedBy(sortColumn, summary.rows, at, otherAt, sort, sortLocale);
        const place = new Map<number, number>();
        bySummary.forEach((row, i) => {
          place.set(row, i);
        });
        const of = (g: number) => place.get(groups[g]?.summary ?? -1) ?? Number.MAX_SAFE_INTEGER;
        groupOrder = [...groupOrder].sort((a, b) => of(a) - of(b) || a - b);
      }
      // And their rows, by the place that falls to them in the order of the whole table.
      const rank = new Uint32Array(rows.length);
      order.forEach((row, i) => {
        rank[row] = i;
      });
      within = (list) => list.slice().sort((a, b) => (rank[a] ?? 0) - (rank[b] ?? 0));
    }
    return groupEntries(groups, groupOrder, open, within);
  }, [grouping, groups, order, rows, mask, sort, sortColumn, sortLocale, open]);

  /** How many of the rows seen are chosen: the «all» checkbox. */
  const selectedAll = useMemo(() => {
    if (selected.size === 0) return "none";
    let shown = 0;
    let on = 0;
    for (let row = 0; row < rows.length; row += 1) {
      if (mask && mask[row] !== 1) continue;
      shown += 1;
      if (selected.has(row)) on += 1;
    }
    return on === 0 ? "none" : on === shown ? "all" : "some";
  }, [selected, rows, mask]);

  /** What the total says when it cannot be calculated here. */
  const unknown = t("noTotal");
  /** The already written subtotals of each group: they are calculated once, not on each scroll. */
  const subtotals = useMemo(() => {
    const cache = new Map<string, Totals>();
    return (group: Group): Totals => {
      let cells = cache.get(group.key);
      if (cells) return cells;
      const summary = grouping?.summary;
      cells = !summary
        ? new Map()
        : !mask
          ? serverCells(
              cols,
              summary,
              summary.rows[group.summary],
              data?.main.truncated ? null : { all: rows, among: group.rows, mask: null },
              unknown,
            )
          : data?.main.truncated
            ? new Map()
            : (ownCells(cols, summary, rows, group.rows, null, unknown) ?? new Map());
      cache.set(group.key, cells);
      return cells;
    };
  }, [grouping, cols, mask, rows, data, unknown]);
  const totalsResult = chosen.showTotals ? data?.extra.totals : undefined;
  // The server total is of all the rows. With a filter the one of what is filtered also goes, if
  // the rows that arrived are all and the columns can be gathered (ADR 0243).
  const filteredCells = useMemo(
    () =>
      totalsResult && mask && !data?.main.truncated
        ? ownCells(cols, totalsResult, rows, null, mask, unknown)
        : null,
    [totalsResult, mask, data, cols, rows, unknown],
  );
  const allCells = useMemo(
    () =>
      totalsResult
        ? serverCells(
            cols,
            totalsResult,
            totalsResult.rows[0],
            data?.main.truncated ? null : { all: rows, among: null, mask: null },
            unknown,
          )
        : null,
    [totalsResult, cols, data, rows, unknown],
  );

  if (!data) return null;
  if (all.length === 0) {
    return <p className="m-0 text-body text-muted-foreground">{t("empty")}</p>;
  }

  const cards = !wide && chosen.phone === "cards";
  const virtual = !cards && chosen.rows === "scroll";
  const slice = pageSlice(entries.length, virtual ? MAX_WINDOW_ROWS : chosen.pageSize, page);
  const context: CellContext = {
    texts: {
      delta: {
        up: shared("delta.up"),
        down: shared("delta.down"),
        flat: shared("delta.flat"),
        missing: shared("delta.missing"),
      },
      tones: { good: shared("tone.good"), bad: shared("tone.bad") },
      rule: {
        success: t("tone.success"),
        warning: t("tone.warning"),
        danger: t("tone.danger"),
      },
      trend: (name) => t("trend", { name }),
      balance: (name) => t("balance", { name }),
      otherUnit: shared("otherUnit"),
    },
    change: write.change,
    progress: write.progress,
    comparable: write.comparable,
    pending:
      !chosen.judgeOpenPeriod &&
      data !== null &&
      data !== undefined &&
      comparisonPending(data.main),
    abbreviate: chosen.abbreviate,
    trends: trend.trends,
    trendKeyAt: trend.keyAt,
    smooth: chosen.smooth,
    trendMax: trend.max,
  };
  const groupView: GroupView | null = grouping
    ? {
        groups,
        open,
        subtotals,
        onToggle: (key) =>
          (mask ? setFolded : setToggled)((before) => {
            const next = new Set(before);
            if (!next.delete(key)) next.add(key);
            return next;
          }),
        keyColumn: all.find((col) => col.at === grouping.keyAt) ?? null,
        texts: {
          open: (name) => t("group.open", { name }),
          close: (name) => t("group.close", { name }),
          count: chosen.groupCount
            ? (size) => t("group.count", { count: size, text: count(size) })
            : null,
        },
      }
    : null;
  const totals: TotalRow[] = [];
  // With a name of its own, that is what it is called, and while something is filtered, which one.
  const own = chosen.totalsName.trim();
  if (filteredCells) {
    const label = own === "" ? t("totalFiltered") : t("ownFiltered", { name: own });
    totals.push({ key: "filtered", label, cells: filteredCells });
  }
  if (allCells && allCells.size > 0) {
    const label = own === "" ? t("totalAll") : t("ownAll", { name: own });
    totals.push({ key: "all", label: mask ? label : own || t("total"), cells: allCells });
  }
  const restart = () => {
    setPage(1);
    setFolded(new Set());
    setRevision((before) => before + 1);
  };
  const pick = (set: ReadonlySet<number>, seeOnly: boolean = onlyPicked !== null) =>
    setPicked({ rows, set, only: seeOnly && set.size > 0 });
  /**
   * The button that removes something goes away with what it removes: focus moves to the table
   * tools, or to its first checkbox if there are none, and is not lost at the start of the
   * document.
   */
  const backToTools = () => {
    for (const selector of ['input[type="search"]', "button[aria-expanded]", "input"]) {
      const found = root.current?.querySelector<HTMLElement>(selector);
      if (found) {
        found.focus();
        return;
      }
    }
  };
  const clearFilters = () => {
    backToTools();
    setFilters(new Map());
    setQuery("");
    pick(selected, false);
    restart();
  };
  const selection: Selection | null = chosen.selectable
    ? {
        rows: selected,
        onToggle: (row) => {
          const next = new Set(selected);
          if (!next.delete(row)) next.add(row);
          pick(next);
        },
        all: selectedAll,
        onToggleAll: () => {
          const next = new Set(selected);
          for (let row = 0; row < rows.length; row += 1) {
            if (mask && mask[row] !== 1) continue;
            if (selectedAll === "all") next.delete(row);
            else next.add(row);
          }
          pick(next);
        },
        labels: { all: t("selectAll"), row: (name) => t("selectRow", { name }) },
      }
    : null;
  const sortBy = (id: string | null, direction: SortDirection = "ascending") => {
    setSort(id === null ? null : { id, direction });
    setPage(1);
  };
  /** A click on the header: ascending, descending and back to as it arrived. */
  const cycle = (col: TableColumn) => {
    if (sort?.id !== col.id) sortBy(col.id);
    else if (sort.direction === "ascending") sortBy(col.id, "descending");
    else sortBy(null);
  };
  const setVisible = (id: string, shown: boolean) => {
    const next = new Set(hidden);
    if (shown) next.delete(id);
    else next.add(id);
    setHidden(next);
  };
  const label = t("label");
  const touch = rowSelection(interactions, data.main);
  const plain = chosen.look === "plain";

  return (
    <div ref={root} className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      {views.length > 0 ? (
        <CellAside>
          <ViewTabs
            label={t("views")}
            views={views.map((view) => ({ label: view.label, count: count(view.rows.size) }))}
            at={viewAt}
            onPick={(at) => {
              setViewAt(at);
              restart();
            }}
          />
        </CellAside>
      ) : null}
      <span
        ref={wideProbe}
        aria-hidden="true"
        className={`hidden md:block ${plain ? "absolute" : ""}`}
      />
      {chosen.search ||
      filterable.length > 0 ||
      chosen.chooseColumns ||
      (cards && chosen.sortable) ? (
        <div className="flex flex-wrap items-end gap-2">
          {chosen.search ? (
            <SearchField
              className="grow basis-40"
              label={t("search")}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                restart();
              }}
            />
          ) : null}
          {filterable.length > 0 ? (
            <button
              type="button"
              className={chipClass(applied.length > 0)}
              aria-expanded={filtersOpen}
              aria-controls={filtersOpen ? filtersId : undefined}
              onClick={() => setFiltersOpen((before) => !before)}
            >
              <Icon name="filter" />
              {applied.length > 0 ? t("filtersOn", { count: applied.length }) : t("filters")}
            </button>
          ) : null}
          <div className="ml-auto flex flex-wrap items-end justify-end gap-2">
            {cards && chosen.sortable ? (
              <>
                <ChoiceMenu
                  label={t("sortBy")}
                  showLabel
                  value={sort?.id ?? ""}
                  onChange={(value) => sortBy(value === "" ? null : value)}
                  options={[
                    { value: "", label: t("sortNone") },
                    ...cols.map((col) => ({ value: col.id, label: col.label })),
                  ]}
                />
                {sort ? (
                  <button
                    type="button"
                    className={buttonClass("secondary")}
                    onClick={() =>
                      sortBy(sort.id, sort.direction === "ascending" ? "descending" : "ascending")
                    }
                  >
                    {t(`direction.${sort.direction}`)}
                  </button>
                ) : null}
              </>
            ) : null}
            {chosen.chooseColumns ? (
              <CheckMenu
                label={t("columns")}
                // The last visible column cannot be hidden: the table is not left empty.
                items={all.map((col) => {
                  const shown = !hidden.has(col.id);
                  return {
                    id: col.id,
                    label: col.label,
                    checked: shown,
                    disabled: shown && cols.length === 1,
                  };
                })}
                onCheckedChange={setVisible}
              />
            ) : null}
          </div>
        </div>
      ) : null}
      {filtersOpen && filterable.length > 0 ? (
        <FilterRow
          id={filtersId}
          cols={filterable}
          rows={rows}
          filters={filters}
          writeTyped={write.inShape({ kind: "number", decimals: null, compact: false })}
          onChange={(id, filter) => {
            setFilters((before) => new Map(before).set(id, filter));
            restart();
          }}
          onClear={() => {
            backToTools();
            setFilters(new Map());
            restart();
          }}
        />
      ) : null}
      {selected.size > 0 ? (
        <SelectionBar
          text={t("selected", { count: selected.size, text: count(selected.size) })}
          only={onlyPicked !== null}
          onOnly={() => {
            pick(selected, onlyPicked === null);
            restart();
          }}
          onClear={() => {
            backToTools();
            pick(NONE);
            restart();
          }}
        />
      ) : null}
      {/* Always on the page: whoever cannot see hears how many rows remain on every change. */}
      <div
        role="status"
        className={
          matched?.count === 0 ? "pt-6 text-center text-body text-muted-foreground" : "sr-only"
        }
      >
        {matched === null
          ? ""
          : matched.count === 0
            ? t("noMatches")
            : t("matches", { count: matched.count, text: count(matched.count) })}
      </div>
      {chosen.showChange ? (
        <ComparisonNote
          result={data.main}
          write={write}
          t={shared}
          showPeriods={chosen.showPeriods}
        />
      ) : null}
      {matched?.count === 0 ? (
        <div className="flex justify-center pb-6">
          <button type="button" className={buttonClass("secondary")} onClick={clearFilters}>
            {t("clear")}
          </button>
        </div>
      ) : cards ? (
        <Cards
          label={label}
          cols={cols}
          rows={rows}
          entries={entries.subarray(slice.from, slice.to)}
          groupView={groupView}
          totals={totals}
          context={context}
          selection={selection}
          touch={touch}
          plain={plain}
          totalsFirst={chosen.totalsPlace === "start"}
        />
      ) : (
        <Grid
          // Another page, another order or another filter: the area starts from the top.
          key={`${slice.page}:${sort?.id ?? ""}:${sort?.direction ?? ""}:${revision}`}
          label={label}
          cols={cols}
          rows={rows}
          entries={entries.subarray(slice.from, slice.to)}
          offset={slice.from}
          total={entries.length}
          groupView={groupView}
          sort={sort}
          onSort={chosen.sortable ? cycle : null}
          headerIcons={chosen.headerIcons}
          totals={totals}
          virtual={virtual}
          heightClass={HEIGHT[chosen.height]}
          pinFirst={wide ? chosen.pinFirst : true}
          context={context}
          selection={selection}
          touch={touch}
          plain={plain}
          showHeader={chosen.showHeader}
          totalsFirst={chosen.totalsPlace === "start"}
          rowSpace={chosen.rowSpace}
          striped={chosen.striped}
          flush={(totals.length > 0 || plain) && slice.pageCount === 1}
        />
      )}
      {slice.pageCount > 1 ? (
        <Pagination
          page={slice.page}
          pageCount={slice.pageCount}
          onPageChange={setPage}
          labels={{
            navigation: t("pages.navigation"),
            previous: t("pages.previous"),
            next: t("pages.next"),
            position: t("pages.position", {
              from: count(slice.from + 1),
              to: count(slice.to),
              total: count(entries.length),
            }),
          }}
        />
      ) : null}
    </div>
  );
}
