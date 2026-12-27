/**
 * La escala del indicador con viñeta y lo que se dibuja sobre ella: los rangos de fondo, la barra
 * del valor y la marca de la meta. Las posiciones son coordenadas del dibujo (de 0 a `SCALE_WIDTH`),
 * no números que se muestren: por eso aquí sí se usa `Number`. Lo que se escribe sale del dato como
 * llegó, en el componente (ADR 0173, «Qué se supone»).
 */
import type { GoodWhen } from "@mixto/widgets-kit/choices";

/** El ancho del dibujo. No son píxeles: el dibujo se estira a su celda. */
export const SCALE_WIDTH = 100;
/** El alto del dibujo, en las mismas unidades. Los rangos lo ocupan entero. */
export const SCALE_HEIGHT = 12;
/** La barra del valor ocupa el tercio del medio del alto. */
const BAR_TOP = 4;
const BAR_HEIGHT = 4;
/** La marca de la meta deja un poco de aire arriba y abajo. */
const MARK_TOP = 1;
const MARK_BOTTOM = 11;

/** Cuántos rangos admite: tres, como los de un semáforo (malo, regular, bueno). */
export const MAX_RANGES = 3;

/**
 * El tono de cada rango, del peor al mejor: los pasos de un solo tono del tema, como pide la base
 * del ADR 0198 («Datos: cantidad», para mapas de calor y rangos). El mejor rango lleva el paso 1,
 * el mismo del carril sin rangos; el peor, el más intenso. Son clases enteras para que Tailwind las
 * vea (ADR 0209).
 */
const BAND_FILLS: readonly string[] = [
  "fill-chart-sequential-3",
  "fill-chart-sequential-2",
  "fill-chart-sequential-1",
];
/** Sin rangos, el carril es uno solo: el paso 1. */
export const TRACK_FILL = "fill-chart-sequential-1";

export interface Scale {
  /** Dónde empieza y dónde termina la escala, en las unidades del valor. */
  readonly start: number;
  readonly end: number;
}

/** Un rango de fondo: desde dónde hasta dónde va, en el dibujo, y su tono. */
export interface Band {
  readonly from: number;
  readonly to: number;
  readonly fill: string;
}

/** Una coordenada del dibujo, a dos decimales. */
const at = (n: number) => String(Math.round(n * 100) / 100);

/**
 * Los límites de los rangos: los que son números, de menor a mayor y sin repetir, hasta
 * `MAX_RANGES`. Cada límite es dónde termina un rango; lo que pasa del último es del último.
 */
export function boundsOf(values: readonly (number | null)[]): number[] {
  const numbers = values.filter((value): value is number => value !== null);
  return [...new Set(numbers)].sort((a, b) => a - b).slice(0, MAX_RANGES);
}

/**
 * La escala: del menor al mayor de lo que hay que mostrar, con el cero siempre adentro (la barra
 * nace en el cero). `null` si no hay nada que medir (todo vale cero).
 */
export function scaleOf(values: readonly (number | null)[]): Scale | null {
  const numbers = values.filter((value): value is number => value !== null);
  const start = Math.min(0, ...numbers);
  const end = Math.max(0, ...numbers);
  return end > start ? { start, end } : null;
}

/** Dónde cae un valor en el dibujo, recortado a la escala. */
export function positionOf(scale: Scale, value: number): number {
  const share = (value - scale.start) / (scale.end - scale.start);
  return Math.min(Math.max(share, 0), 1) * SCALE_WIDTH;
}

/**
 * Los rangos de fondo, en el orden de la escala. Con los límites `b1 < b2 < b3`, los rangos van del
 * comienzo de la escala a `b1`, de `b1` a `b2` y de `b2` al final: el último límite solo dice hasta
 * dónde llega, como mínimo, la escala (`scaleOf` lo incluye). El tono va del peor al mejor según
 * qué dirección es buena: si lo bueno es subir (o «ninguna»), el peor es el de abajo; si lo bueno es
 * bajar, el de arriba. Un solo límite no separa nada: queda un fondo, como sin rangos.
 */
export function bandsOf(scale: Scale, bounds: readonly number[], goodWhen: GoodWhen): Band[] {
  const count = Math.min(bounds.length, MAX_RANGES);
  if (count === 0) return [];
  const edges = [scale.start, ...bounds.slice(0, count - 1), scale.end];
  const fills = count === 1 ? [TRACK_FILL] : BAND_FILLS.slice(MAX_RANGES - count);
  const ordered = goodWhen === "down" ? [...fills].reverse() : fills;
  return Array.from({ length: count }, (_, i) => ({
    from: positionOf(scale, edges[i] ?? scale.start),
    to: positionOf(scale, edges[i + 1] ?? scale.end),
    fill: ordered[i] ?? TRACK_FILL,
  }));
}

/** El trazo de un rectángulo que ocupa el alto entero, de `from` a `to`. */
export function bandPath(band: Band): string {
  return `M${at(band.from)} 0H${at(band.to)}V${SCALE_HEIGHT}H${at(band.from)}Z`;
}

/** La barra del valor: del cero al valor, hacia la derecha o hacia la izquierda. */
export function barPath(scale: Scale, value: number): string {
  const zero = positionOf(scale, 0);
  const to = positionOf(scale, value);
  if (to === zero) return "";
  const [left, right] = to > zero ? [zero, to] : [to, zero];
  return `M${at(left)} ${BAR_TOP}H${at(right)}V${BAR_TOP + BAR_HEIGHT}H${at(left)}Z`;
}

/** La marca de la meta: una raya vertical en su lugar. */
export function markPath(scale: Scale, goal: number): string {
  const x = at(positionOf(scale, goal));
  return `M${x} ${MARK_TOP}V${MARK_BOTTOM}`;
}
