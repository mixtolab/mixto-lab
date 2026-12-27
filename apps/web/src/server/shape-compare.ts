/**
 * La comparación de período de una forma, dentro del hilo de formas (ADR 0264). Comparar es trabajo
 * sincrónico como el de la forma, y el doble: aquí corre con su tope de memoria y de tiempo, y no en
 * el hilo del proceso (ADR 0175).
 *
 * El alineado es el del motor (`comparePeriod` y `compareMeasure`, ADR 0162). Recorre las filas
 * enteras, así que las tablas del pedido se desarman aquí, una sola vez por tramo y solo las que
 * alguna forma pide.
 *
 * De lo alineado sale solo el valor con que se compara cada campo: es lo único que se muestra, y lo
 * demás (la variación de cada celda, los puntos que solo están en el otro período) multiplicaba por
 * cuatro lo que viaja al proceso y al navegador.
 */
import {
  compareMeasure,
  comparePeriod,
  type PeriodPlan,
  planCalendar,
  planShift,
  type ShapedResult,
  type ShapeRequest,
  unpackRows,
} from "@mixto/query";
import type {
  AlignedComparison,
  ComparePlanSpec,
  PackedShapeJob,
  ShapeJob,
} from "./shape-protocol";

type Raw = ShapeJob["input"];

const planOf = (spec: ComparePlanSpec): PeriodPlan =>
  spec.kind === "calendar"
    ? planCalendar(spec.calendar, spec.current)
    : planShift(spec.alignment, spec.current);

const once = <T>(make: () => T): (() => T) => {
  let made: { value: T } | undefined;
  return () => {
    made ??= { value: make() };
    return made.value;
  };
};

/**
 * La comparación de cada forma del pedido: `null` si esa forma no se compara. Lo que el motor no
 * puede comparar sale como su error.
 */
export function comparerOf(
  job: ShapeJob | PackedShapeJob,
): (
  name: string,
  shape: ShapeRequest,
) => { readonly current: ShapedResult; readonly aligned: AlignedComparison } | null {
  const { compare, context } = job;
  if (compare === undefined) return () => null;
  const rowsOf = (input: Raw | PackedShapeJob["input"]) =>
    once((): Raw => ("buffer" in input ? unpackRows(input) : input));
  const current = rowsOf(job.input);
  const others = compare.others.map(rowsOf);
  const align = (name: string, shape: ShapeRequest) => {
    const task = compare.tasks.get(name);
    if (task === undefined) return null;
    const input = {
      request: shape,
      context,
      datasetMeasures: compare.datasetMeasures,
      path: task.path,
      rangeColumn: task.kind === "period" ? task.rangeColumn : null,
    };
    if (task.kind === "measure") return compareMeasure(input, current(), task.field);
    const other = task.other === null ? null : (others[task.other]?.() ?? null);
    return comparePeriod(input, current(), other, planOf(task.plan));
  };
  return (name, shape) => {
    const done = align(name, shape);
    if (done === null) return null;
    const values = done.rows.map((row) => row.values.map((value) => value.comparison));
    return { current: done.current, aligned: { measures: done.measures, values } };
  };
}
