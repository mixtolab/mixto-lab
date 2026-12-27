/**
 * La punta de una barra va redondeada y su base, recta sobre el eje (ADR 0198 y 0215). Un tema no
 * puede decirlo: no sabe si la barra crece hacia arriba o hacia el lado. Aquí cada serie de barras
 * recibe el radio de sus esquinas según hacia dónde crece.
 *
 * En una pila, la punta es la de la última parte que crece hacia cada lado (`roundStackEnds`): las
 * de abajo van rectas, separadas por su borde.
 */
import { chartScale } from "@mixto/core";

/** Lo que se usa del modelo de la librería. */
export interface BarShapeModels {
  eachSeriesByType(
    type: "bar",
    each: (series: {
      option: { stack?: unknown; itemStyle?: object };
      /** El eje de las categorías: si es horizontal, las barras crecen hacia arriba. */
      getBaseAxis(): { isHorizontal(): boolean };
    }) => void,
  ): void;
}

const R = chartScale.barRadius;
/** Las cuatro esquinas, desde arriba a la izquierda y en el sentido del reloj. */
const UP = [R, R, 0, 0];
const SIDEWAYS = [0, R, R, 0];

export function roundBarEnds(models: BarShapeModels): void {
  models.eachSeriesByType("bar", (series) => {
    const stacked = series.option.stack !== undefined && series.option.stack !== null;
    if (stacked) return;
    const borderRadius = series.getBaseAxis().isHorizontal() ? UP : SIDEWAYS;
    // Un objeto nuevo: el que está puede ser el mismo del tema, que comparten todas las series.
    series.option.itemStyle = { ...series.option.itemStyle, borderRadius };
  });
}

type Dict = Record<string, unknown>;

const isDict = (value: unknown): value is Dict =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Hacia dónde crece una barra negativa: la punta está del otro lado. */
const DOWN = [0, 0, R, R];
const BACKWARDS = [R, 0, 0, R];

const amount = (item: unknown): number => {
  const value = isDict(item) ? item.value : item;
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
};

/**
 * La punta de cada pila: en cada categoría, la última parte sobre cero lleva las esquinas de
 * arriba (o de la derecha) y la última bajo cero, las de abajo (o de la izquierda). Se decide con
 * la opción entera, antes de dibujar: la librería no sabe cuál parte quedó al final. Si la leyenda
 * de la librería apaga esa parte, la pila queda con la punta recta hasta que vuelve. Recibe la
 * opción que va a la librería y devuelve otra: la de quien la dio no se toca.
 */
export function roundStackEnds<O extends Dict>(option: O): O {
  if (!Array.isArray(option.series)) return option;
  const series = option.series.map((one: unknown) => (isDict(one) ? one : {}));
  // Con las categorías en el eje vertical, las barras crecen hacia el lado.
  const [categories] = Array.isArray(option.yAxis) ? option.yAxis : [option.yAxis];
  const horizontal = isDict(categories) && categories.type === "category";
  const stackOf = (one: Dict): string =>
    one.type === "bar" && typeof one.stack === "string" && Array.isArray(one.data) ? one.stack : "";
  const ends = new Map<string, number>();
  const key = (stack: string, index: number, value: number) =>
    `${stack}\u0000${index}\u0000${value > 0}`;
  series.forEach((one, at) => {
    const stack = stackOf(one);
    if (stack === "" || one.spacer === true) return;
    (one.data as unknown[]).forEach((item, index) => {
      const value = amount(item);
      if (value !== 0) ends.set(key(stack, index, value), at);
    });
  });
  if (ends.size === 0) return option;
  const capped = series.map((one, at) => {
    const stack = stackOf(one);
    if (stack === "") return one;
    const data = (one.data as unknown[]).map((item, index) => {
      const value = amount(item);
      if (value === 0 || ends.get(key(stack, index, value)) !== at) return item;
      const radius = value > 0 ? (horizontal ? SIDEWAYS : UP) : horizontal ? BACKWARDS : DOWN;
      const base = isDict(item) ? item : { value: item };
      const style = isDict(base.itemStyle) ? base.itemStyle : {};
      return { ...base, itemStyle: { ...style, borderRadius: radius } };
    });
    return { ...one, data };
  });
  return { ...option, series: capped };
}
