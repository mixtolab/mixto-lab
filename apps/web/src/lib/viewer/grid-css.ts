/**
 * Las posiciones de la grilla de una página, como reglas de CSS (ADR 0166). La política de
 * contenido bloquea el atributo `style` (ADR 0058), así que van en una etiqueta `<style>` con
 * nonce. Los anchos donde cambia la disposición salen de `breakpointScale` del tema, la única
 * lista (una consulta `@media` no puede leer una variable). El alto de fila y el espacio salen de
 * la escala de espacio del tema.
 */
import { breakpointScale, PAGE_GRID_COLUMNS, PAGE_NAME_PATTERN } from "@mixto/core";
import type { ViewBox, ViewFrame, ViewWidget } from "./model";

/**
 * El alto mínimo de una fila de la grilla, en pasos de la escala de espacio: 100 px con la unidad
 * de fábrica, que es 4 (ADR 0214). El alto fijo de fila se va con el visor nuevo.
 */
export const GRID_ROW_STEPS = 25;
/** El espacio entre celdas, en pasos de la escala de espacio. */
export const GRID_GAP_STEPS = 4;

/** Desde qué ancho vale cada punto de quiebre; el teléfono vale desde cero. */
export const GRID_BREAKPOINTS = {
  tablet: breakpointScale.md,
  desktop: breakpointScale.lg,
} as const;

const steps = (n: number) => `calc(var(--spacing) * ${n})`;

/**
 * El alto mínimo de una caja de `h` filas. Lo pone la celda, no la fila: una fila que quedó vacía
 * (un widget oculto) se cierra sola, y la silueta de carga ocupa ya el tamaño final.
 */
const minHeight = (h: number) => steps(h * GRID_ROW_STEPS + (h - 1) * GRID_GAP_STEPS);

/**
 * Una celda sin tarjeta (un control, ADR 0292) no toma el alto mínimo de su fila: mide lo que mide
 * su ficha, y una fila de filtros queda del alto de un campo.
 */
function place(id: string, box: ViewBox, frame: ViewFrame, inside: boolean): string {
  const height = frame === "bare" ? "" : `;min-height:${minHeight(box.h)}`;
  const rule = `[data-mx-cell="${id}"]{grid-column:${box.x + 1}/span ${box.w};grid-row:${box.y + 1}/span ${box.h}${height}}`;
  // An area may run its cells as a line (the filter bar), where the position in the grid means
  // nothing: the same reading order, rows first, is what places them there.
  return inside
    ? `${rule}[data-mx-cell="${id}"]{order:${box.y * PAGE_GRID_COLUMNS + box.x}}`
    : rule;
}

const isBox = (box: ViewBox): boolean => Object.values(box).every((n) => Number.isInteger(n));

/**
 * Las reglas de una página. Un id o una caja que no tengan la forma del documento no se escriben
 * (el documento ya los valida): nada de lo que se interpola puede salirse de la regla.
 */
export function gridCss(
  widgets: readonly (Pick<ViewWidget, "id" | "layout"> & {
    readonly frame?: ViewFrame;
    readonly parent?: ViewWidget["parent"];
  })[],
  /**
   * Con un nombre, los puntos de quiebre miran el ancho de ese contenedor y no el de la ventana: la
   * vista previa del editor se ve como la página en un espacio de ese ancho (ADR 0236).
   */
  container?: string,
  /** Desde qué anchos cambia la disposición. */
  breakpoints: Readonly<Record<keyof typeof GRID_BREAKPOINTS, number>> = GRID_BREAKPOINTS,
): string {
  const from = (width: number) =>
    container === undefined
      ? `@media (min-width:${width}px)`
      : `@container ${container} (min-width:${width}px)`;
  const safe = widgets.filter(
    (w) => PAGE_NAME_PATTERN.test(w.id) && Object.values(w.layout).every(isBox),
  );
  const rules = (breakpoint: "phone" | "tablet" | "desktop") =>
    safe
      .map((w) => place(w.id, w.layout[breakpoint], w.frame ?? "card", w.parent != null))
      .join("");
  return [
    `[data-mx-grid]{display:grid;grid-template-columns:repeat(${PAGE_GRID_COLUMNS},minmax(0,1fr));grid-auto-rows:minmax(0,auto);gap:${steps(GRID_GAP_STEPS)}}`,
    rules("phone"),
    `${from(breakpoints.tablet)}{${rules("tablet")}}`,
    `${from(breakpoints.desktop)}{${rules("desktop")}}`,
  ].join("\n");
}
