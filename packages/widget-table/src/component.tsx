import { buttonClass, ChoiceMenu, chipClass, Icon, Pagination, SearchField } from "@mixto/ui";
import type { WidgetColumn, WidgetData, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { CheckMenu } from "@mixto/widgets-kit/check-menu";
import { ComparisonNote } from "@mixto/widgets-kit/comparison-note";
import {
  comparedValue,
  comparisonPending,
  writers as makeWriters,
  slotIndex,
} from "@mixto/widgets-kit/numbers";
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
import type { CellContext, Selection, TableColumn } from "./cell";
import { type ColumnFilter, type Filter, isActive, matching } from "./filter";
import { Grid, type GroupView, sameName, type TotalRow, type Totals } from "./grid";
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
  type Sort,
  sortLocaleOf,
  sortRows,
} from "./rows";
import { FilterRow, SelectionBar } from "./toolbar";

/** El alto máximo de la zona que se desplaza, en la unidad de espacio del tema. */
const HEIGHT: Readonly<Record<Height, string>> = {
  short: "max-h-64",
  medium: "max-h-96",
  tall: "max-h-144",
};

/** Con qué forma se escriben los conteos (filas, páginas): un entero. */
const COUNT: WidgetColumn = { name: "", type: "integer", role: null };

const NO_ROWS: readonly (readonly unknown[])[] = [];
const NONE: ReadonlySet<number> = new Set();

/** Las columnas de la ranura `columns`, con sus ajustes y lo que se sabe de sus valores. */
function columnsOf(
  data: WidgetData | null,
  chosen: TableOptions,
  write: ReturnType<typeof makeWriters>,
): TableColumn[] {
  if (!data) return [];
  const main = data.main;
  // Un mismo campo puede estar dos veces en la ranura: cada columna tiene su propia llave.
  const seen = new Map<string, number>();
  // La barra va en una sola columna: la primera medida de la que no se pidió otra forma.
  let barred = false;
  return (main.slots.columns ?? []).flatMap((name, position) => {
    const times = (seen.get(name) ?? 0) + 1;
    seen.set(name, times);
    const at = slotIndex(main, "columns", position);
    const column = main.columns[at];
    if (!column) return [];
    const given = chosen.columns[position] ?? DEFAULT_COLUMN;
    const bar =
      chosen.bars &&
      !barred &&
      given.display === "auto" &&
      column.role === "measure" &&
      isNumeric(column);
    if (bar) barred = true;
    const own = bar ? { ...given, display: "bar" as const } : given;
    const previous =
      chosen.showChange && comparedValue(main, 0, name) !== undefined
        ? (index: number) => comparedValue(main, index, name)
        : null;
    const againstAt = own.against === null ? -1 : slotIndex(main, "against", own.against);
    const asNumber = isNumeric(column) && own.display !== "link" && own.display !== "trend";
    return [
      {
        id: `${name}:${times}`,
        at,
        column,
        own,
        label: own.label || column.label || name,
        end: own.align === "end" || (own.align === "auto" && asNumber),
        write: write.value(column, {
          format: own.format,
          decimals: own.decimals,
          abbreviate: chosen.abbreviate,
        }),
        stats: columnStats(main.rows, at, isNumeric(column)),
        againstAt,
        againstColumn: main.columns[againstAt],
        previous,
      },
    ];
  });
}

/** Lo que dice la fila `row` de un total o subtotal del servidor en cada columna que tiene uno. */
function serverCells(
  cols: readonly TableColumn[],
  result: WidgetResult,
  row: readonly unknown[] | undefined,
): Totals {
  const cells = new Map<string, string>();
  if (!row) return cells;
  for (const col of cols) {
    const at = sameName(result, col);
    if (at >= 0) cells.set(col.id, col.write(row[at]));
  }
  return cells;
}

/**
 * El total de unas filas, calculado aquí (ADR 0243), en las columnas que tienen total del servidor.
 * Donde no se puede (un promedio, una columna tapada, algo que no es número) dice `unknown`: no se
 * inventa. `null` si no se puede en ninguna.
 */
function ownCells(
  cols: readonly TableColumn[],
  server: WidgetResult,
  rows: readonly (readonly unknown[])[],
  among: Uint32Array | null,
  mask: Uint8Array | null,
  unknown: string,
): Totals | null {
  const cells = new Map<string, string>();
  let some = false;
  for (const col of cols) {
    const at = sameName(server, col);
    if (at < 0) continue;
    const how = col.column.masked ? null : combineOf(server.columns[at]?.agg, col.column.agg);
    const value = how === null ? undefined : combineRows(rows, col.at, how, among, mask);
    if (value !== undefined) some = true;
    cells.set(col.id, value === undefined ? unknown : col.write(value));
  }
  return some ? cells : null;
}

/** Los valores del minigráfico de cada fila (forma `trend`), por su llave y en orden de fecha. */
function trendsOf(data: WidgetData | null): {
  trends: Map<string, number[]> | null;
  keyAt: number;
} {
  const result = data?.extra.trend;
  if (!data || !result) return { trends: null, keyAt: -1 };
  const keyAt = slotIndex(result, "key");
  const axisAt = slotIndex(result, "axis");
  const valueAt = slotIndex(result, "values");
  const keyName = result.slots.key?.[0];
  const mainKeyAt = data.main.columns.findIndex((column) => column.name === keyName);
  if (keyAt < 0 || axisAt < 0 || valueAt < 0 || mainKeyAt < 0) return { trends: null, keyAt: -1 };
  const ordered = [...result.rows].sort((a, b) => {
    const x = String(a[axisAt]);
    const y = String(b[axisAt]);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const trends = new Map<string, number[]>();
  for (const row of ordered) {
    const value = numeric(row[valueAt]);
    if (Number.isNaN(value)) continue;
    const key = String(row[keyAt] ?? "");
    const list = trends.get(key);
    if (list) list.push(value);
    else trends.set(key, [value]);
  }
  // Un minigráfico dibuja a lo más los puntos de un año: los más nuevos.
  for (const [key, list] of trends) {
    if (list.length > MAX_TREND_POINTS) trends.set(key, list.slice(-MAX_TREND_POINTS));
  }
  return { trends, keyAt: mainKeyAt };
}

/**
 * La tabla (ADR 0191 y 0241). Ordenar, cambiar de página, abrir un grupo, elegir columnas,
 * buscar, filtrar y elegir filas son de quien mira y viven aquí; los datos, sus totales y sus
 * subtotales llegan ya calculados del servidor, y aquí solo se ubican y se escriben con la función
 * de formato. Los estados los dibuja el visor.
 */
export default function Table({ data, format, options }: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.table");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  const count = useMemo(() => write.of(COUNT), [write]);
  const all = useMemo(() => columnsOf(data, chosen, write), [data, chosen, write]);
  const trend = useMemo(() => trendsOf(data), [data]);

  const [sort, setSort] = useState<Sort | null>(null);
  const [page, setPage] = useState(1);
  /** Lo que quien mira cambió respecto de lo que trae la página; `null`: nada todavía. */
  const [hiddenByViewer, setHidden] = useState<ReadonlySet<string> | null>(null);
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  /** Los grupos que quien mira cerró mientras busca o filtra: ahí parten todos abiertos. */
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState("");
  const search = useDeferredValue(query);
  const [filters, setFilters] = useState<ReadonlyMap<string, Filter>>(new Map());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  /**
   * Las filas elegidas, y si se ven solo ellas, valen para las filas con que se eligieron: si
   * llegan otras, se suelta todo junto. Sin ninguna elegida tampoco queda «solo las elegidas».
   */
  const [picked, setPicked] = useState<{
    rows: unknown;
    set: ReadonlySet<number>;
    only: boolean;
  }>({ rows: null, set: NONE, only: false });
  const root = useRef<HTMLDivElement | null>(null);
  /** Cambia con cada búsqueda o filtro: la tabla vuelve arriba. */
  const [revision, setRevision] = useState(0);
  /** ¿La pantalla es más ancha que un teléfono? Lo dice el tema, por una clase; aquí se lee. */
  const [wide, setWide] = useState(true);
  const wideProbe = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const read = () => setWide(wideProbe.current ? wideProbe.current.offsetParent !== null : true);
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);

  const rows = data?.main.rows ?? NO_ROWS;
  const sortLocale = sortLocaleOf(format.environment);
  const hidden = useMemo(
    () => hiddenByViewer ?? new Set(all.filter((col) => col.own.hidden).map((col) => col.id)),
    [hiddenByViewer, all],
  );
  const cols = useMemo(() => all.filter((col) => !hidden.has(col.id)), [all, hidden]);
  const sortColumn = sort === null ? undefined : all.find((col) => col.at === sort.column);

  const selected = chosen.selectable && picked.rows === rows ? picked.set : NONE;
  const only = picked.only && selected.size > 0 ? selected : null;
  /** Las columnas que se leen como texto: en ellas se busca y se filtra. */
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
        return [{ at: col.at, write: col.write, filter, scale: percent ? 100 : 1 }];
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

  /** Donde busca el buscador: lo que se ve, y el nombre de cada grupo aunque su columna no. */
  const searched = useMemo(() => {
    const key = grouping ? all.find((col) => col.at === grouping.keyAt) : undefined;
    return key && !readable.some((col) => col.at === key.at) ? [...readable, key] : readable;
  }, [grouping, all, readable]);
  /** Lo escrito de cada fila, que el buscador va guardando. Vale para estas filas y columnas. */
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
        // Sin tildes ni mayúsculas según el idioma del espacio, como el orden.
        locale: sortLocale,
        written,
      }),
    [rows, applied, terms, searched, only, sortLocale, written],
  );
  const mask = matched?.mask ?? null;

  /** El orden de todas las filas, o `null` si van como llegaron. */
  const order = useMemo(
    () => (sort && sortColumn ? sortRows(rows, sortColumn.column, sort, sortLocale) : null),
    [rows, sort, sortColumn, sortLocale],
  );

  /** Los grupos con las filas que se ven; el que se queda sin ninguna no se dibuja. */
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
          // Lo que quien mira tocó es lo contrario de como parten los grupos.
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
      // Los grupos se ordenan por su subtotal de esa columna, si la forma `groups` lo trae.
      const at = summary.columns.findIndex((column) => column.name === sortColumn.column.name);
      if (at >= 0) {
        const bySummary = sortRows(
          summary.rows,
          summary.columns[at],
          { column: at, direction: sort.direction },
          sortLocale,
        );
        const place = new Map<number, number>();
        bySummary.forEach((row, i) => {
          place.set(row, i);
        });
        const of = (g: number) => place.get(groups[g]?.summary ?? -1) ?? Number.MAX_SAFE_INTEGER;
        groupOrder = [...groupOrder].sort((a, b) => of(a) - of(b) || a - b);
      }
      // Y sus filas, por el lugar que les toca en el orden de toda la tabla.
      const rank = new Uint32Array(rows.length);
      order.forEach((row, i) => {
        rank[row] = i;
      });
      within = (list) => list.slice().sort((a, b) => (rank[a] ?? 0) - (rank[b] ?? 0));
    }
    return groupEntries(groups, groupOrder, open, within);
  }, [grouping, groups, order, rows, mask, sort, sortColumn, sortLocale, open]);

  /** Cuántas de las filas que se ven están elegidas: la casilla de «todas». */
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

  /** Lo que dice el total cuando no se puede calcular aquí. */
  const unknown = t("noTotal");
  /** Los subtotales ya escritos de cada grupo: se calculan una vez, no en cada desplazamiento. */
  const subtotals = useMemo(() => {
    const cache = new Map<string, Totals>();
    return (group: Group): Totals => {
      let cells = cache.get(group.key);
      if (cells) return cells;
      const summary = grouping?.summary;
      cells = !summary
        ? new Map()
        : !mask
          ? serverCells(cols, summary, summary.rows[group.summary])
          : data?.main.truncated
            ? new Map()
            : (ownCells(cols, summary, rows, group.rows, null, unknown) ?? new Map());
      cache.set(group.key, cells);
      return cells;
    };
  }, [grouping, cols, mask, rows, data, unknown]);
  const totalsResult = chosen.showTotals ? data?.extra.totals : undefined;
  // El total del servidor es de todas las filas. Con un filtro va también el de lo filtrado, si las
  // filas que llegaron son todas y las columnas se pueden juntar (ADR 0243).
  const filteredCells = useMemo(
    () =>
      totalsResult && mask && !data?.main.truncated
        ? ownCells(cols, totalsResult, rows, null, mask, unknown)
        : null,
    [totalsResult, mask, data, cols, rows, unknown],
  );
  const allCells = useMemo(
    () => (totalsResult ? serverCells(cols, totalsResult, totalsResult.rows[0]) : null),
    [totalsResult, cols],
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
          count: (size) => t("group.count", { count: size, text: count(size) }),
        },
      }
    : null;
  const totals: TotalRow[] = [];
  if (filteredCells) {
    totals.push({ key: "filtered", label: t("totalFiltered"), cells: filteredCells });
  }
  if (allCells) {
    totals.push({ key: "all", label: mask ? t("totalAll") : t("total"), cells: allCells });
  }
  const restart = () => {
    setPage(1);
    setFolded(new Set());
    setRevision((before) => before + 1);
  };
  const pick = (set: ReadonlySet<number>, seeOnly: boolean = only !== null) =>
    setPicked({ rows, set, only: seeOnly && set.size > 0 });
  /**
   * El botón que quita algo se va con lo que quita: el foco pasa a las herramientas de la tabla,
   * o a su primera casilla si no hay ninguna, y no se pierde al principio del documento.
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
  const sortBy = (column: number | null, direction: Sort["direction"] = "ascending") => {
    setSort(column === null ? null : { column, direction });
    setPage(1);
  };
  /** Un clic en el encabezado: sube, baja y vuelve a como llegó. */
  const cycle = (col: TableColumn) => {
    if (sort?.column !== col.at) sortBy(col.at);
    else if (sort.direction === "ascending") sortBy(col.at, "descending");
    else sortBy(null);
  };
  const setVisible = (id: string, shown: boolean) => {
    const next = new Set(hidden);
    if (shown) next.delete(id);
    else next.add(id);
    setHidden(next);
  };
  const label = t("label");

  return (
    <div ref={root} className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <span ref={wideProbe} aria-hidden="true" className="hidden md:block" />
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
                  value={sort ? String(sort.column) : ""}
                  onChange={(value) => sortBy(value === "" ? null : Number(value))}
                  options={[
                    { value: "", label: t("sortNone") },
                    ...cols.map((col) => ({ value: String(col.at), label: col.label })),
                  ]}
                />
                {sort ? (
                  <button
                    type="button"
                    className={buttonClass("secondary")}
                    onClick={() =>
                      sortBy(
                        sort.column,
                        sort.direction === "ascending" ? "descending" : "ascending",
                      )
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
                // La última columna a la vista no se puede esconder: la tabla no queda vacía.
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
          only={only !== null}
          onOnly={() => {
            pick(selected, only === null);
            restart();
          }}
          onClear={() => {
            backToTools();
            pick(NONE);
            restart();
          }}
        />
      ) : null}
      {/* Siempre en la página: quien no ve oye cuántas filas quedan cada vez que cambia. */}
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
        />
      ) : (
        <Grid
          // Otra página, otro orden u otro filtro: la zona parte de arriba.
          key={`${slice.page}:${sort?.column ?? ""}:${sort?.direction ?? ""}:${revision}`}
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
          flush={totals.length > 0 && slice.pageCount === 1}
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
