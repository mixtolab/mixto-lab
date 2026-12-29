/** El minigráfico: de un resultado a los puntos y al trazo. Sin librería de gráficos. */
import type { WidgetResult } from "@mixto/widgets";
import { slotIndex, toNumber } from "./numbers";

/** Tope de puntos del minigráfico y de su tabla: con más, quedan los últimos. */
export const MAX_TREND_POINTS = 366;

/**
 * La caja del dibujo. No son píxeles: el dibujo se estira a su celda (`preserveAspectRatio="none"`)
 * y los trazos conservan su grosor (`vector-effect`).
 */
export const SPARK_WIDTH = 100;
export const SPARK_HEIGHT = 100;

export interface TrendPoint {
  /** El lugar de su fila en el resultado: no se repite, aunque se repita la fecha. */
  readonly id: number;
  /** El valor de la ranura de eje, como llegó (se escribe con la función de formato). */
  readonly axis: unknown;
  readonly value: number;
  /** El valor de la ranura tal como llegó, para escribirlo con la forma de su columna. */
  readonly raw: unknown;
}

export interface Trend {
  readonly points: readonly TrendPoint[];
  readonly axisColumn: number;
  readonly valueColumn: number;
  /** Había más puntos que el tope: solo están los últimos. */
  readonly cut: boolean;
}

/**
 * Los puntos de la forma adicional `trend`, de lo más antiguo a lo más nuevo. Los valores que no
 * son número se dejan fuera. Se ordena por fecha solo si todas se leen: con una que no, queda el
 * orden de la forma.
 */
export function trendOf(result: WidgetResult | undefined, position = 0): Trend | null {
  if (!result) return null;
  const axisColumn = slotIndex(result, "axis");
  // Con varios indicadores, el que sigue cada uno está en su mismo lugar de la ranura.
  const valueColumn = slotIndex(result, "values", position);
  if (axisColumn < 0 || valueColumn < 0) return null;
  const read = result.rows.flatMap((row, id) => {
    const value = toNumber(row[valueColumn]);
    return value === null ? [] : [{ id, axis: row[axisColumn], value, raw: row[valueColumn] }];
  });
  const times = read.map((point) => Date.parse(String(point.axis)));
  const ordered = times.every((time) => !Number.isNaN(time))
    ? read
        .map((point, i) => ({ point, time: times[i] ?? 0 }))
        .sort((a, b) => a.time - b.time)
        .map(({ point }) => point)
    : read;
  const cut = ordered.length > MAX_TREND_POINTS;
  const points = cut ? ordered.slice(-MAX_TREND_POINTS) : ordered;
  return points.length === 0 ? null : { points, axisColumn, valueColumn, cut };
}

/**
 * Los puntos del valor más bajo y del más alto, para escribirlos desde el dato como llegó: el
 * `value` de un punto pasó por `Number` y, con más de 15 dígitos, se escribiría con otros.
 */
export function extremes(points: readonly TrendPoint[]): {
  low: TrendPoint | undefined;
  high: TrendPoint | undefined;
} {
  let low = points[0];
  let high = points[0];
  for (const point of points) {
    if (low === undefined || point.value < low.value) low = point;
    if (high === undefined || point.value > high.value) high = point;
  }
  return { low, high };
}

/** Una coordenada del dibujo, a dos decimales. No es un número que se muestre: va al trazo. */
const at = (n: number) => String(Math.round(n * 100) / 100);

/** Dónde cae cada valor en la caja: de izquierda a derecha, el más alto arriba. */
export function sparkPoints(values: readonly number[]): { x: number; y: number }[] {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low;
  const step = values.length > 1 ? SPARK_WIDTH / (values.length - 1) : 0;
  return values.map((value, i) => ({
    // Un solo punto va al final, donde va el más nuevo.
    x: values.length > 1 ? i * step : SPARK_WIDTH,
    // Una serie plana va por el medio.
    y: span === 0 ? SPARK_HEIGHT / 2 : (1 - (value - low) / span) * SPARK_HEIGHT,
  }));
}

/** El trazo de la serie. Con menos de dos puntos no hay línea que dibujar: vacío. */
export function sparkPath(values: readonly number[]): string {
  if (values.length < 2) return "";
  return sparkPoints(values)
    .map(({ x, y }, i) => `${i === 0 ? "M" : "L"}${at(x)} ${at(y)}`)
    .join(" ");
}

/** The last step of the series, on the same scale as `sparkPath`: what the accent color marks. */
export function sparkTail(values: readonly number[]): string {
  return sparkPoints(values)
    .slice(-2)
    .map(({ x, y }, i) => `${i === 0 ? "M" : "L"}${at(x)} ${at(y)}`)
    .join(" ");
}

/**
 * El punto del último valor: un trazo casi sin largo que, con la punta redonda, se ve como un
 * círculo del grosor del trazo. Un `<circle>` se deformaría al estirar el dibujo.
 */
export function sparkDot(values: readonly number[]): string {
  const last = sparkPoints(values).at(-1);
  return last ? `M${at(last.x)} ${at(last.y)}h0.01` : "";
}
