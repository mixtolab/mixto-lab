/**
 * El clic en un punto (ADR 0205): lo que necesita la selección cruzada desde un gráfico (ADR 0195,
 * punto 6), dicho en los términos de la opción que armó el widget y no en los de la librería.
 *
 * - Un punto se puede elegir si la opción le declaró su fila: `row`, en el dato (`{ value, row }`,
 *   también en un nodo o un flujo). Es el índice de una fila de `data.main.rows`, que es lo que el
 *   widget emite como `row` (ADR 0195, punto 1). Un punto sin fila no se elige.
 * - **Un clic sobre un punto** entrega su fila y el lugar de su serie en `option.series`.
 * - **Un clic en un gráfico con aviso por eje** (`tooltip.trigger: "axis"`) que no cae sobre un
 *   punto elige lo que el aviso está mostrando: la categoría bajo el cursor, que la librería ya
 *   ubicó al moverlo (en el teléfono, al tocar). Entrega la fila que comparten los puntos del
 *   aviso que la tienen, y ninguna serie (`series: null`): se eligió la categoría entera. Si esos
 *   puntos traen filas distintas (una fila por categoría y serie), la categoría no es una fila y
 *   no se elige nada.
 *
 * El widget no ve la librería: recibe un `ChartPick`.
 */
import type { init } from "./lib";
import type { ChartOption } from "./option";

/** Lo que entrega el clic en un punto. */
export interface ChartPick {
  /** La fila que la opción declaró en el punto (`row`): un índice de `data.main.rows`. */
  readonly row: number;
  /**
   * El lugar de la serie del punto en `option.series`. `null` cuando se eligió una categoría
   * entera, en un gráfico con aviso por eje.
   */
  readonly series: number | null;
}

type Chart = ReturnType<typeof init>;

/** Una fila declarada: un entero desde cero. */
export function isRow(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function rowOf(item: unknown): number | null {
  if (item === null || typeof item !== "object" || Array.isArray(item)) return null;
  const row = (item as { row?: unknown }).row;
  return isRow(row) ? row : null;
}

interface TipPoint {
  seriesIndex?: unknown;
  dataIndex?: unknown;
}

/**
 * Los puntos que muestra un aviso por eje. Es la forma con que la librería (echarts 6.1.0) avisa
 * que abrió el aviso de una categoría: `dataByCoordSys[].dataByAxis[].seriesDataIndices[]`. Si una
 * versión nueva la cambia, `pick.test.ts` da rojo («elige la categoría bajo el cursor»).
 */
function tipPoints(event: unknown): TipPoint[] {
  const systems = (event as { dataByCoordSys?: unknown }).dataByCoordSys;
  if (!Array.isArray(systems)) return [];
  return systems.flatMap((system: { dataByAxis?: unknown }) =>
    Array.isArray(system?.dataByAxis)
      ? system.dataByAxis.flatMap((axis: { seriesDataIndices?: unknown }) =>
          Array.isArray(axis?.seriesDataIndices) ? (axis.seriesDataIndices as TipPoint[]) : [],
        )
      : [],
  );
}

/** Lo que la librería dice de un clic, de su interfaz pública. */
export interface ClickParams {
  readonly componentType?: unknown;
  readonly seriesIndex?: unknown;
  readonly data?: unknown;
}

/**
 * El punto de un clic que la librería atendió. `undefined` si no cayó sobre una serie (una marca,
 * un eje, la leyenda); `null` si cayó sobre un punto sin fila, que tampoco elige su categoría.
 */
export function pointPick(params: ClickParams): ChartPick | null | undefined {
  if (params.componentType !== "series" || typeof params.seriesIndex !== "number") return undefined;
  const row = rowOf(params.data);
  return row === null ? null : { row, series: params.seriesIndex };
}

/**
 * Escucha los clics de `chart` y entrega cada punto elegido a `onPick`. Se llama una vez, al
 * armar el gráfico: los oyentes siguen valiendo cuando cambian la opción o el tema. `option` es la
 * opción que se está dibujando: un aviso por eje nombra cada punto por su lugar en la serie, y el
 * dato se lee de ahí, tal como lo escribió el widget.
 */
export function listenPicks(
  chart: Chart,
  option: () => ChartOption,
  onPick: (pick: ChartPick) => void,
): void {
  const raw = (series: number, index: number): unknown => {
    const data = option().series[series]?.data;
    return Array.isArray(data) ? data[index] : undefined;
  };

  /** La categoría que muestra el aviso por eje ahora, o nada si está cerrado o no es por eje. */
  let shown: TipPoint[] = [];
  /** La categoría que eligió el último clic, mientras no se sepa si cayó sobre un punto. */
  let category: number | null = null;

  chart.on("showTip", (event: unknown) => {
    shown = tipPoints(event);
  });
  chart.on("hideTip", () => {
    shown = [];
  });

  // La superficie avisa del clic antes que la librería diga si cayó sobre un punto: la categoría
  // queda en espera hasta que termina el clic, y un punto la reemplaza.
  chart.getZr().on("click", () => {
    category = shownRow();
    if (category === null) return;
    queueMicrotask(() => {
      if (category !== null && !chart.isDisposed()) onPick({ row: category, series: null });
      category = null;
    });
  });

  chart.on("click", (params: ClickParams) => {
    const pick = pointPick(params);
    if (pick === undefined) return;
    category = null;
    if (pick) onPick(pick);
  });

  /**
   * La fila de la categoría que muestra el aviso: la que comparten los puntos que la tienen. Con
   * filas distintas, o sin ninguna, `null`.
   */
  function shownRow(): number | null {
    const rows = new Set<number>();
    for (const point of shown) {
      if (typeof point.seriesIndex !== "number" || typeof point.dataIndex !== "number") continue;
      const row = rowOf(raw(point.seriesIndex, point.dataIndex));
      if (row !== null) rows.add(row);
    }
    const [only, ...more] = rows;
    return only !== undefined && more.length === 0 ? only : null;
  }
}
