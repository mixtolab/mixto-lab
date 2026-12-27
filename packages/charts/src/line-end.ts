/**
 * De los puntos de una línea solo se ve el último, con un anillo del color del fondo (ADR 0198 y
 * 0215). Un tema no puede decirlo: le habla a la serie entera, no a un punto. Aquí, después de que
 * la librería reparte los colores, cada punto recibe su propio estilo: el último, opaco y con su
 * anillo; los demás, transparentes.
 *
 * Los demás siguen estando: un punto transparente todavía recibe el cursor y el toque, así que se
 * puede elegir (ADR 0205), y bajo el cursor aparece, porque el resaltado del tema lo vuelve opaco.
 */
import { chartScale } from "@mixto/core";

interface PointStyle {
  opacity?: number;
  stroke?: unknown;
  lineWidth?: number;
}

/** Lo que se usa del modelo de la librería para el relleno. */
export interface LineAreaModels {
  eachSeriesByType(
    type: "line",
    each: (series: { option: { areaStyle?: object | null } }) => void,
  ): void;
}

/**
 * El relleno bajo una línea deja ver la grilla (ADR 0198). Solo se toca la serie que lo pidió: una
 * línea sin `areaStyle` sigue sin relleno.
 */
export function softenLineAreas(models: LineAreaModels): void {
  models.eachSeriesByType("line", (series) => {
    const area = series.option.areaStyle;
    if (area === undefined || area === null) return;
    // Un objeto nuevo: el que está es el de la opción del widget.
    series.option.areaStyle = { ...area, opacity: chartScale.areaOpacity };
  });
}

/** Lo que se usa del modelo de la librería. */
export interface LineEndModels {
  get(key: "backgroundColor"): unknown;
  eachSeriesByType(
    type: "line",
    each: (series: {
      getData(): {
        count(): number;
        /** El nombre de la dimensión que lleva el valor. */
        mapDimension(axis: string): string;
        get(dimension: string, index: number): unknown;
        ensureUniqueItemVisual(index: number, key: "style"): PointStyle;
      };
      /** El eje de las categorías o del tiempo: el valor va en el otro. */
      getBaseAxis(): { dim: string };
    }) => void,
  ): void;
}

/** El último punto con valor de la serie, o -1 si no tiene ninguno. */
function lastWithValue(count: number, valueAt: (index: number) => unknown): number {
  for (let index = count - 1; index >= 0; index -= 1) {
    const value = valueAt(index);
    if (typeof value === "number" && Number.isFinite(value)) return index;
  }
  return -1;
}

export function showLineEnds(models: LineEndModels): void {
  const background = models.get("backgroundColor");
  models.eachSeriesByType("line", (series) => {
    const data = series.getData();
    const valueDimension = data.mapDimension(series.getBaseAxis().dim === "x" ? "y" : "x");
    const last = lastWithValue(data.count(), (index) => data.get(valueDimension, index));
    for (let index = 0; index < data.count(); index += 1) {
      const style = data.ensureUniqueItemVisual(index, "style");
      if (index === last) {
        style.opacity = 1;
        style.stroke = background;
        style.lineWidth = chartScale.endPointRing;
      } else {
        style.opacity = 0;
      }
    }
  });
}
