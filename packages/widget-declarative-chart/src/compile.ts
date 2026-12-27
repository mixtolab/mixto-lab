/**
 * De la especificación al gráfico (ADR 0210). Lo que el esquema no puede ver sin datos se revisa
 * aquí, antes de dibujar: que haya una capa por columna, que cada anotación nombre una capa y que
 * una pila junte capas de una sola clase. Después, la especificación se vuelve un `SeriesPlan` y la
 * opción sale de `seriesOption`, la pieza de los widgets de series; la misma revisión que hace la
 * capa al dibujar (`checkChartOption`) corre aquí, para que la celda diga qué rechazó.
 */
import { type ChartOption, ChartOptionError, checkChartOption } from "@mixto/charts";
import type { WidgetResult } from "@mixto/widgets";
import { option as optionAt } from "@mixto/widgets-kit/choices";
import { type SeriesPart, type SeriesPlan, seriesOption } from "@mixto/widgets-kit/series";
import type { DeclarativeOptions, Layer } from "./options";

/** La ranura de las columnas que dibujan las capas. */
export const VALUES_SLOT = "values";

/** Por qué no se dibuja una especificación. Cada razón tiene su clave de idioma. */
export const SPEC_PROBLEMS = [
  /** Las capas no son una por columna de la ranura. */
  "layers_mismatch",
  /** Una anotación nombra una capa que no existe. */
  "unknown_series",
  /** Una pila junta capas de clases distintas. */
  "mixed_stack",
  /** La capa de gráficos rechazó la opción compilada: un defecto de este widget. */
  "layer_rejected",
] as const;
export type SpecProblemReason = (typeof SPEC_PROBLEMS)[number];

export interface SpecProblem {
  readonly reason: SpecProblemReason;
  /** El campo de la especificación, en JSON Pointer desde sus opciones (`/annotations/1/series`). */
  readonly field: string;
  readonly params: Readonly<Record<string, string | number>>;
}

export type Compiled =
  | { readonly ok: true; readonly plan: SeriesPlan; readonly option: ChartOption }
  | { readonly ok: false; readonly problem: SpecProblem };

/** Las reglas que piden varias opciones o las columnas que llegaron. La primera que falla. */
function specProblem(
  result: WidgetResult,
  chosen: DeclarativeOptions,
  raw: unknown,
): SpecProblem | null {
  const layers = chosen.layers.length;
  const columns = result.slots[VALUES_SLOT]?.length ?? 0;
  if (layers !== columns) {
    return { reason: "layers_mismatch", field: "/layers", params: { layers, columns } };
  }
  // Se lee de lo que trae la especificación, no de `readMarks`: esa lectura salta lo que no
  // entiende y correría los lugares.
  const notes = optionAt(raw, "annotations");
  if (Array.isArray(notes)) {
    for (const [index, note] of notes.entries()) {
      const series = optionAt(note, "series") ?? 0;
      if (typeof series === "number" && series >= layers) {
        return {
          reason: "unknown_series",
          field: `/annotations/${index}/series`,
          params: { series, layers },
        };
      }
    }
  }
  const piles = new Map<string, Layer["kind"]>();
  for (const [index, layer] of chosen.layers.entries()) {
    if (layer.stack === null) continue;
    const first = piles.get(layer.stack);
    if (first === undefined) piles.set(layer.stack, layer.kind);
    else if (first !== layer.kind) {
      return {
        reason: "mixed_stack",
        field: `/layers/${index}/stack`,
        params: { stack: layer.stack },
      };
    }
  }
  return null;
}

export function compileSpec(
  result: WidgetResult,
  chosen: DeclarativeOptions,
  raw: unknown,
  currency?: string | undefined,
): Compiled {
  const problem = specProblem(result, chosen, raw);
  if (problem) return { ok: false, problem };
  // Una parte por capa: la cuenta ya se comparó con la de las columnas de la ranura.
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
