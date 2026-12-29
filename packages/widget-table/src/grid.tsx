/**
 * La tabla como tabla (ADR 0191): encabezado fijo, primera columna fija, totales al pie, y de las
 * filas solo las que se ven más un margen. Lo que no se dibuja lo ocupa un espaciador cuyo alto
 * sale del alto de fila del tema: un dibujo vacío de una fila de ancho y `n` de alto. Así ninguna
 * medida se escribe aquí ni hace falta un atributo `style` (ADR 0058 y 0186).
 */
import { Icon, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@mixto/ui";
import type { WidgetResult } from "@mixto/widgets";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import {
  CellContent,
  type CellContext,
  headerIcon,
  RowCheck,
  type Selection,
  type TableColumn,
} from "./cell";
import { FIRST_PAINT_ROWS, type Group, rowWindow, type Sort } from "./rows";

/** Lo escrito en cada columna de un total o subtotal, por la llave de la columna. */
export type Totals = ReadonlyMap<string, string>;

/** Una fila del pie: su nombre y lo que dice en cada columna que tiene total. */
export interface TotalRow {
  readonly key: "filtered" | "all";
  readonly label: string;
  readonly cells: Totals;
}

export interface GroupView {
  readonly groups: readonly Group[];
  readonly open: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
  /** Los subtotales del grupo: los de la página o, con filtro, los de sus filas a la vista. */
  readonly subtotals: (group: Group) => Totals;
  /** La columna llave, para escribir el nombre del grupo. */
  readonly keyColumn: TableColumn | null;
  readonly texts: {
    readonly open: (name: string) => string;
    readonly close: (name: string) => string;
    readonly count: (count: number) => string;
  };
}

export interface GridProps {
  readonly label: string;
  /** Las columnas a la vista, en orden. */
  readonly cols: readonly TableColumn[];
  readonly rows: readonly (readonly unknown[])[];
  /** Lo que se dibuja en este tramo (`groupEntries`): filas y encabezados de grupo. */
  readonly entries: ArrayLike<number>;
  /** Cuántas entradas hay antes de este tramo y cuántas en total: para decir qué fila es cada una. */
  readonly offset: number;
  readonly total: number;
  readonly groupView: GroupView | null;
  readonly sort: Sort | null;
  /** `null`: no se puede ordenar. */
  readonly onSort: ((column: TableColumn) => void) | null;
  /** Each column's name carries the icon of what it holds. */
  readonly headerIcons: boolean;
  /** Las filas del pie (forma `totals`): con filtro, la de lo filtrado y la de todo. */
  readonly totals: readonly TotalRow[];
  /** Solo se dibujan las filas visibles, dentro de una zona con este alto máximo. */
  readonly virtual: boolean;
  readonly heightClass: string;
  readonly pinFirst: boolean;
  readonly context: CellContext;
  /** `null`: no se eligen filas. */
  readonly selection: Selection | null;
  /** Nada va debajo de la tabla y termina en su total: en una celda llega al borde de abajo. */
  readonly flush: boolean;
}

/** El lugar de la columna con ese nombre en otro resultado (totales, subtotales), o -1. */
export const sameName = (result: WidgetResult, col: TableColumn) =>
  result.columns.findIndex((column) => column.name === col.column.name);

/** El alto de una fila en píxeles: el ancho del dibujo de prueba, que mide una fila del tema. */
const unitOf = (probe: RefObject<SVGSVGElement | null>) =>
  probe.current?.getBoundingClientRect().width || 0;

/** Filas que no se dibujan: una caja de `count` filas de alto, medida con el alto de fila del tema. */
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
 * Sin anclaje de desplazamiento (ADR 0191, punto 1). Al desplazar, la ventana de filas cambia: el
 * espaciador de arriba crece y el de abajo se achica. El navegador, por su cuenta, corre la zona
 * para que el elemento que se veía (el espaciador de abajo) quede donde estaba, y la zona salta al
 * final. Medido en Chromium: sin esto la fila 50.000 queda 2.199.472 px fuera de lugar.
 */
export const NO_SCROLL_ANCHOR = "[overflow-anchor:none]";

const PINNED_BODY = "sticky left-0 bg-card";
const PINNED_CHOSEN = "sticky left-0 bg-accent";
/** A thin line between columns, as in the approved sample (ADR 0296). */
const COLUMN_LINES =
  "[&_td]:border-r-(length:--mx-border-thin) [&_th]:border-r-(length:--mx-border-thin) [&_td:last-child]:border-r-0 [&_th:last-child]:border-r-0";
const PINNED_HEAD = "sticky left-0 bg-table-header";
const PINNED_FOOT = "sticky left-0 bg-muted";

const GROUP_TOGGLE = "inline-flex h-(--mx-table-row-height) items-center gap-2 font-strong";

/**
 * El encabezado de un grupo: su nombre, cuántas filas tiene y el botón que lo abre o lo cierra.
 * `still` lo dibuja sin botón, para la fila que solo fija el ancho de la columna.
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
  const name = view.keyColumn ? view.keyColumn.write(group.value) : group.key;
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
      <span className="numeric text-caption font-regular text-muted-foreground">
        {view.texts.count(group.rows.length)}
      </span>
    </Box>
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
  const span = Math.max(1, cols.length);
  const align = (col: TableColumn) => (col.end ? "text-right" : "text-left");
  const sortOf = (col: TableColumn) =>
    sort?.column === col.at ? sort.direction : ("none" as const);

  const body: ReactNode[] = [];
  for (let i = shown.start; i < shown.end; i += 1) {
    const entry = entries[i] ?? 0;
    const index = offset + i + 2;
    if (entry < 0) {
      const group = groupView?.groups[-entry - 1];
      if (!group || !groupView) continue;
      const summary = groupView.subtotals(group);
      body.push(
        <TableRow key={`g:${group.key}`} aria-rowindex={index} data-group={group.key}>
          {cols.map((col, c) => (
            <TableCell
              key={col.id}
              numeric={c > 0 && col.end}
              className={`whitespace-nowrap py-0 ${c === 0 && pinFirst ? PINNED_BODY : ""}`}
            >
              {c === 0 ? (
                <GroupToggle view={groupView} group={group} />
              ) : summary.has(col.id) ? (
                <span className="font-strong">{summary.get(col.id)}</span>
              ) : null}
            </TableCell>
          ))}
        </TableRow>,
      );
      continue;
    }
    const row = rows[entry];
    if (!row) continue;
    const chosen = selection?.rows.has(entry) ?? false;
    body.push(
      <TableRow
        key={entry}
        aria-rowindex={index}
        data-row={entry}
        {...(selection ? { selected: chosen } : {})}
      >
        {cols.map((col, c) => (
          <TableCell
            key={col.id}
            numeric={col.end}
            className={`whitespace-nowrap py-0 ${c === 0 && pinFirst ? (chosen ? PINNED_CHOSEN : PINNED_BODY) : ""}`}
          >
            {c === 0 && selection ? (
              <span className={`flex items-center gap-2 ${groupView ? "pl-5" : ""}`}>
                <RowCheck
                  label={selection.labels.row(col.write(row[col.at]))}
                  checked={chosen}
                  onChange={() => selection.onToggle(entry)}
                />
                {/* Una columna de números sigue alineada a la derecha, con la casilla a la izquierda. */}
                <span className={col.end ? "ml-auto" : "min-w-0"}>
                  <CellContent col={col} row={row} index={entry} context={context} />
                </span>
              </span>
            ) : c === 0 && groupView ? (
              // Bajo su grupo, la fila va un paso adentro.
              <span className="block pl-5">
                <CellContent col={col} row={row} index={entry} context={context} />
              </span>
            ) : (
              <CellContent col={col} row={row} index={entry} context={context} />
            )}
          </TableCell>
        ))}
      </TableRow>,
    );
  }

  const zone = (
    <section
      ref={viewport}
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: una caja con desplazamiento se opera con teclado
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
      // Dentro de una celda la tabla va de borde a borde, como la tarjeta que la lleva.
      className={`relative min-w-0 overflow-auto border-y-(length:--mx-border-thin) [&_td:first-child]:pl-card [&_td:last-child]:pr-card [&_th:first-child]:pl-card [&_th:last-child]:pr-card ${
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
        className={`w-full border-collapse text-body ${COLUMN_LINES}`}
      >
        <TableHead className="sticky top-0 layer-sticky">
          <tr aria-rowindex={1} className="h-(--mx-table-row-height)">
            {cols.map((col, c) => (
              <TableHeader
                key={col.id}
                numeric={col.end}
                {...(onSort ? { sort: sortOf(col), onSort: () => onSort(col), quiet: true } : {})}
                {...(c === 0 && selection
                  ? {
                      lead: (
                        <RowCheck
                          label={selection.labels.all}
                          checked={selection.all === "all"}
                          indeterminate={selection.all === "some"}
                          onChange={selection.onToggleAll}
                        />
                      ),
                    }
                  : {})}
                className={c === 0 && pinFirst ? PINNED_HEAD : ""}
              >
                {headerIcons ? (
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
          {/* Las filas que fijan el ancho de cada columna: sin alto y fuera de la lectura. Con
              ellas la columna mide lo mismo se dibuje la fila que se dibuje. */}
          <tr aria-hidden data-sizer="">
            {cols.map((col, c) => (
              <TableCell
                key={col.id}
                numeric={col.end}
                // La primera columna guarda el lugar de la casilla.
                className={`py-0 ${
                  c === 0
                    ? selection
                      ? groupView
                        ? "[&>div]:pl-12"
                        : "[&>div]:pl-7"
                      : groupView
                        ? "[&>div]:pl-5"
                        : ""
                    : ""
                }`}
              >
                {[...new Set([col.stats.widestNumber, col.stats.longestText])]
                  .filter((at) => at >= 0)
                  .map((at) => (
                    <div key={at} className="invisible h-0 overflow-hidden whitespace-nowrap">
                      <CellContent
                        col={col}
                        row={rows[at] ?? []}
                        index={at}
                        context={context}
                        still
                      />
                    </div>
                  ))}
                {c === 0 && groupView
                  ? widestGroup(groupView.groups).map((group) => (
                      <div
                        key={group.key}
                        className="invisible h-0 overflow-hidden whitespace-nowrap"
                      >
                        <GroupToggle view={groupView} group={group} still />
                      </div>
                    ))
                  : null}
              </TableCell>
            ))}
          </tr>
        </TableHead>
        <TableBody>
          <Spacer count={shown.start} span={span} />
          {body}
          <Spacer count={count - shown.end} span={span} />
        </TableBody>
        {totals.length > 0 ? (
          <tfoot className="sticky bottom-0 layer-sticky border-t-(length:--mx-border-thick) bg-muted text-foreground">
            {totals.map((line, i) => (
              <tr
                key={line.key}
                data-total={line.key}
                aria-rowindex={total + 2 + i}
                className={`h-(--mx-table-row-height) ${i === 0 ? "font-strong" : "text-muted-foreground"}`}
              >
                {cols.map((col, c) => (
                  <TableCell
                    key={col.id}
                    numeric={col.end && line.cells.has(col.id)}
                    className={`whitespace-nowrap py-0 ${align(col)} ${c === 0 && pinFirst ? PINNED_FOOT : ""}`}
                  >
                    {c === 0 && totals.length > 1 && line.cells.has(col.id) ? (
                      // Con dos totales, el nombre no se pierde si la primera columna también suma.
                      <span className="mr-2 text-caption">{line.label}</span>
                    ) : null}
                    {line.cells.get(col.id) ?? (c === 0 ? line.label : null)}
                  </TableCell>
                ))}
              </tr>
            ))}
          </tfoot>
        ) : null}
      </table>
    </section>
  );
  // En una celda de la grilla, la zona ocupa el alto que sobra, en filas enteras; fuera de una
  // celda vale el alto máximo de la opción `height`.
  return (
    <div
      className={`min-w-0 in-data-mx-cell:-mx-card ${flush ? "in-data-mx-cell:-mb-card" : ""} ${
        virtual
          ? "in-data-mx-cell:relative in-data-mx-cell:min-h-48 in-data-mx-cell:grow in-data-mx-cell:basis-0"
          : ""
      }`}
    >
      {zone}
    </div>
  );
}

/** El grupo de nombre más largo: su encabezado fija el ancho de la primera columna. */
function widestGroup(groups: readonly Group[]): Group[] {
  let widest: Group | undefined;
  for (const group of groups) {
    if (!widest || group.key.length > widest.key.length) widest = group;
  }
  return widest ? [widest] : [];
}
