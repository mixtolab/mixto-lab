/**
 * The period comparison of a shape, inside the shape thread (ADR 0264). Comparing is synchronous
 * work like that of the shape, and double: here it runs with its memory and time cap, and not in the
 * process thread (ADR 0175).
 *
 * The alignment is that of the engine (`comparePeriod` and `compareMeasure`, ADR 0162). It walks the
 * whole rows, so the tables of the request are unpacked here, only once per slice and only those
 * some shape asks for.
 *
 * From what was aligned only the value each field is compared with comes out: it is the only thing
 * shown, and the rest (the variation of each cell, the points that are only in the other period)
 * multiplied by four what travels to the process and to the browser.
 */
import {
  compareMeasure,
  comparePeriod,
  compareShaped,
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

export const planOf = (spec: ComparePlanSpec): PeriodPlan =>
  spec.kind === "calendar"
    ? planCalendar(spec.calendar, spec.current, spec.until, spec.unit)
    : planShift(spec.alignment, spec.current, spec.until, spec.unit);

const once = <T>(make: () => T): (() => T) => {
  let made: { value: T } | undefined;
  return () => {
    made ??= { value: make() };
    return made.value;
  };
};

/**
 * The comparison of each shape of the request: `null` if that shape is not compared. What the
 * engine cannot compare comes out as its error.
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
      request: task.kind === "shaped" ? task.request : shape,
      context,
      datasetMeasures: compare.datasetMeasures,
      path: task.path,
      rangeColumn: task.kind === "measure" ? null : task.rangeColumn,
    };
    if (task.kind === "shaped") {
      const { against } = task;
      const { compared, paired } = compareShaped(
        input,
        { ...task.current, rows: current().rows },
        against.kind === "measure"
          ? against
          : {
              kind: "period",
              plan: planOf(against.plan),
              other:
                against.other === null
                  ? null
                  : { ...against.other.head, rows: others[against.other.at]?.().rows ?? [] },
            },
      );
      // Whoever asks already has the current rows: they do not travel back.
      return { ...compared, current: { ...compared.current, rows: [] }, paired };
    }
    if (task.kind === "measure") {
      return { ...compareMeasure(input, current(), task.field), paired: undefined };
    }
    const other = task.other === null ? null : (others[task.other]?.() ?? null);
    return { ...comparePeriod(input, current(), other, planOf(task.plan)), paired: undefined };
  };
  return (name, shape) => {
    const done = align(name, shape);
    if (done === null) return null;
    const values = done.rows.map((row) => row.values.map((value) => value.comparison));
    const { current, measures, complete, paired } = done;
    return {
      current,
      aligned: {
        measures,
        values,
        ...(complete === undefined ? {} : { complete }),
        ...(paired === undefined ? {} : { paired }),
      },
    };
  };
}
