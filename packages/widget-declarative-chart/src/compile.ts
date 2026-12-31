/**
 * From the specification to the chart (ADR 0210). What the schema cannot see without data is
 * checked here, before drawing: that there is one layer per column, that each annotation names a
 * layer and that a stack joins layers of a single kind. After that, the specification becomes a
 * `SeriesPlan` and the option comes from `seriesOption`, the piece of the series widgets; the same
 * check the layer makes on drawing (`checkChartOption`) runs here, so that the cell says what it
 * rejected.
 */
import { type ChartOption, ChartOptionError, checkChartOption } from "@mixto/charts";
import type { WidgetResult } from "@mixto/widgets";
import { type SeriesPart, type SeriesPlan, seriesOption } from "@mixto/widgets-kit/series";
import type { DeclarativeOptions } from "./options";
import { ruleProblems, VALUES_SLOT } from "./rules";

export { VALUES_SLOT };

/** Why a specification is not drawn. Each reason has its language key. */
export const SPEC_PROBLEMS = [
  /** The layers are not one per column of the slot. */
  "layers_mismatch",
  /** An annotation names a layer that does not exist. */
  "unknown_series",
  /** A stack joins layers of different kinds. */
  "mixed_stack",
  /** The chart layer rejected the compiled option: a defect of this widget. */
  "layer_rejected",
] as const;
export type SpecProblemReason = (typeof SPEC_PROBLEMS)[number];

export interface SpecProblem {
  readonly reason: SpecProblemReason;
  /** The field of the specification, in JSON Pointer from its options (`/annotations/1/series`). */
  readonly field: string;
  readonly params: Readonly<Record<string, string | number>>;
}

export type Compiled =
  | { readonly ok: true; readonly plan: SeriesPlan; readonly option: ChartOption }
  | { readonly ok: false; readonly problem: SpecProblem };

/** The first rule that fails, with what arrived. */
function specProblem(
  result: WidgetResult,
  chosen: DeclarativeOptions,
  raw: unknown,
): SpecProblem | null {
  const [first] = ruleProblems(chosen, raw, result.slots[VALUES_SLOT]?.length ?? 0);
  if (!first) return null;
  return { reason: first.reason, field: `/${first.path.join("/")}`, params: first.params };
}

export function compileSpec(
  result: WidgetResult,
  chosen: DeclarativeOptions,
  raw: unknown,
  currency?: string | undefined,
): Compiled {
  const problem = specProblem(result, chosen, raw);
  if (problem) return { ok: false, problem };
  // One part per layer: the count was already compared with that of the slot's columns.
  const series: SeriesPart[] = chosen.layers.map((layer, position) => ({
    type: layer.kind === "bar" ? "bar" : "line",
    name: layer.name || (result.slots[VALUES_SLOT]?.[position] ?? ""),
    slot: VALUES_SLOT,
    position,
    projection: null,
    valueAxis: 0,
    stack: layer.stack,
    area: layer.kind === "area",
  }));
  const plan: SeriesPlan = {
    axis: "axis",
    series,
    valueAxes: [{ slot: VALUES_SLOT, form: chosen.form }],
    horizontal: false,
    marks: chosen.marks,
  };
  const option = seriesOption(result, plan, currency);
  try {
    checkChartOption(option);
  } catch (error) {
    if (!(error instanceof ChartOptionError)) throw error;
    return {
      ok: false,
      problem: { reason: "layer_rejected", field: "", params: { path: error.path } },
    };
  }
  return { ok: true, plan, option };
}
