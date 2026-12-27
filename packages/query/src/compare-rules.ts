/**
 * Qué comparación pide un resultado de una página, qué parámetro se desplaza y qué dice un
 * calendario propio (ADR 0162). Todo puro: las reglas con nombre llegan por quien llama, y el
 * calendario, ya leído.
 *
 * Nada de lo que falla cambia por otra comparación ni queda sin comparar en silencio: es un error
 * con su ruta y su razón, como los del documento de página (ADR 0151, punto 4).
 */
import {
  AppError,
  type CalendarAlignmentRule,
  type ComparisonRule,
  type DatasetParameter,
  type DocumentProblem,
  type PageWidget,
  pageVariableSchema,
} from "@mixto/core";
import type { ResultColumn } from "./access";
import {
  type CalendarAlignment,
  type CalendarProblem,
  type CalendarProblemReason,
  checkCalendar,
  previousPeriodRule,
  type ShiftRule,
} from "./compare-dates";
import type { DateRange } from "./dates";
import type { QueryResult } from "./execute";

export type ComparisonProblemReason =
  /** La regla con nombre no existe en el espacio, o no hay de dónde leer reglas. */
  | "rule_not_found"
  /** La variable pide una regla que la página no nombra. */
  | "rule_not_in_page"
  /** La variable que dice la comparación no llegó. */
  | "unknown_variable"
  | "invalid_value"
  /** El dataset no tiene ningún parámetro de rango de fechas: no hay qué desplazar. */
  | "range_param_missing"
  /** Tiene más de uno y la página no dice cuál. */
  | "range_param_ambiguous"
  /** El que nombra la página no es un parámetro de rango del dataset. */
  | "range_param_unknown"
  /** El rango quedó sin elegir: no hay contra qué desplazar. */
  | "range_not_chosen"
  /**
   * La consulta del dataset no aplica el parámetro de rango (no lo nombra, o va en un bloque que
   * quedó fuera): las dos consultas serían la misma y la variación, falsa.
   */
  | "range_param_not_applied"
  /** El calendario no existe en este espacio, o no tiene versión publicada. */
  | "calendar_not_found"
  /** Quien mira no tiene permiso para leer el calendario. */
  | "calendar_forbidden"
  /** Su consulta no se pudo correr. `params.code` dice la clase de error. */
  | "calendar_failed"
  | "calendar_column_missing"
  | "calendar_wrong_type"
  /** Una de sus columnas llega vacía por los permisos de quien mira. */
  | "calendar_masked"
  /** Llegó cortado: no se sabe qué falta. */
  | "calendar_truncated"
  /** La forma no entrega ninguna medida numérica que comparar. */
  | "nothing_to_compare"
  /** La columna contra la que se compara no es un número. */
  | "against_not_numeric"
  /** La forma filtra por una fecha, y el filtro recortaría el otro período. */
  | "date_filter_not_comparable"
  /** Hay más de una dimensión de fecha: no se sabe cuál pasa por la regla. */
  | "date_dimension_ambiguous"
  /**
   * La forma agrupa por una fecha y el dataset no dice qué columna trae la fecha que filtra el
   * rango (`column: null`, ADR 0176): no se puede probar que es la que se desplaza.
   */
  | "date_dimension_unproven"
  /** La forma agrupa por una fecha que no es la columna del rango: no es la que se desplaza. */
  | "date_dimension_not_range"
  /** Las fechas del resultado no son las del rango: no es la fecha que se desplaza. */
  | "date_dimension_outside_range"
  /** Instantes del día de al lado: la fuente no corta los días en la zona del espacio. */
  | "date_dimension_other_zone"
  /** Dos filas con las mismas dimensiones: no se sabe cuál se compara con cuál. */
  | "duplicate_key"
  /** Uno de los dos resultados llegó cortado. */
  | "comparison_truncated"
  /** El calendario salta fechas y el resultado no trae la fecha para dejar solo las parejas. */
  | "calendar_not_contiguous"
  /** El dataset no admite el rango desplazado. `params.problem` dice por qué. */
  | "comparison_range_rejected"
  /** Entre las dos consultas se publicó otra versión del dataset o cambió su conexión. */
  | "dataset_changed"
  /** El acceso de quien pide cambió entre las dos consultas. */
  | "access_changed"
  | CalendarProblemReason;

export type ComparisonProblem = DocumentProblem<ComparisonProblemReason>;

export function comparisonError(
  problems: readonly ComparisonProblem[],
  code: "validation_failed" | "forbidden" = "validation_failed",
): AppError {
  return new AppError(code, "The comparison cannot be applied", {
    details: { reason: "comparison_not_applicable", problems },
  });
}

export const comparisonProblem = (
  path: string,
  reason: ComparisonProblemReason,
  params: ComparisonProblem["params"] = {},
): AppError =>
  comparisonError(
    [{ path, reason, params }],
    reason === "calendar_forbidden" || reason === "calendar_masked"
      ? "forbidden"
      : "validation_failed",
  );

// ── Qué se compara ─────────────────────────────────────────────────────────────────────

/** El `compare` de un resultado, como lo escribe el documento de página. */
export type PageCompare = NonNullable<NonNullable<PageWidget["data"]>["compare"]>;

/**
 * El valor de una variable de comparación, o `undefined` si no lo es. Llega de la dirección web,
 * que no pasa por la revisión del documento: se revisa con el mismo esquema, como si fuera el valor
 * por defecto de la variable.
 */
function comparisonValue(value: unknown) {
  if (value === null || value === undefined) return undefined;
  const parsed = pageVariableSchema.safeParse({ type: "comparison", default: value });
  return parsed.success && parsed.data.type === "comparison"
    ? (parsed.data.default ?? undefined)
    : undefined;
}

/** Cómo se alinean las fechas de una comparación de período. */
export type PeriodAlignment =
  | { readonly kind: "previous_period" }
  | ShiftRule
  | (CalendarAlignmentRule & { readonly ruleName: string });

export type ResolvedComparison =
  /** Otra columna del mismo resultado: no se desplaza ni se consulta nada. */
  | { readonly kind: "measure"; readonly field: string }
  | { readonly kind: "period"; readonly alignment: PeriodAlignment };

export interface ComparisonSources {
  /** Las variables de la página ya resueltas. */
  readonly variables: Readonly<Record<string, unknown>>;
  /** Las reglas con nombre que la página nombra (`pageComparisonRuleNames`). */
  readonly pageRules: ReadonlySet<string>;
  /** La regla guardada de ese nombre en el espacio, o `undefined`. */
  readonly rule: (name: string) => ComparisonRule | undefined;
}

/**
 * La comparación de un resultado, o `null` si la variable que la decide está sin elegir. `path`
 * es la ruta de `compare` en el documento.
 */
export function resolveComparison(
  compare: PageCompare,
  sources: ComparisonSources,
  path: string,
): ResolvedComparison | null {
  const against = compare.against;
  if (against.kind === "measure") return { kind: "measure", field: against.field };

  let chosen: Exclude<PageCompare["against"], { kind: "measure" | "variable" }>;
  let at = `${path}/against`;
  if (against.kind === "variable") {
    at = `${at}/name`;
    if (!Object.hasOwn(sources.variables, against.name)) {
      throw comparisonProblem(at, "unknown_variable", { name: against.name });
    }
    const value = sources.variables[against.name];
    if (value === null) return null;
    const parsed = comparisonValue(value);
    if (parsed === undefined) throw comparisonProblem(at, "invalid_value", { name: against.name });
    chosen = parsed;
    if (chosen.kind === "rule" && !sources.pageRules.has(chosen.name)) {
      throw comparisonProblem(at, "rule_not_in_page", { name: chosen.name });
    }
  } else {
    chosen = against;
  }

  switch (chosen.kind) {
    case "previous_period":
      return { kind: "period", alignment: { kind: "previous_period" } };
    case "previous_year":
      return { kind: "period", alignment: { kind: "shift", amount: 1, unit: "year" } };
    case "shift":
      return { kind: "period", alignment: chosen };
    case "rule": {
      const alignment = sources.rule(chosen.name)?.alignment;
      if (alignment === undefined) {
        throw comparisonProblem(at, "rule_not_found", { name: chosen.name });
      }
      return {
        kind: "period",
        alignment: alignment.kind === "shift" ? alignment : { ...alignment, ruleName: chosen.name },
      };
    }
  }
}

/** El desplazamiento de una alineación que no es un calendario. */
export function shiftOf(
  alignment: Exclude<PeriodAlignment, { kind: "calendar" }>,
  range: DateRange,
): ShiftRule {
  return alignment.kind === "shift" ? alignment : previousPeriodRule(range);
}

// ── El parámetro que se desplaza ───────────────────────────────────────────────────────

/** El parámetro de rango que se desplaza: su nombre y la columna que dice su definición. */
export interface RangeParam {
  readonly name: string;
  /** La columna del resultado que trae la fecha que filtra (ADR 0176), o `null`. */
  readonly column: string | null;
}

export function pickRangeParam(
  parameters: readonly DatasetParameter[],
  rangeParam: string | undefined,
  path: string,
): RangeParam {
  const ranges = parameters.flatMap((parameter) =>
    parameter.type === "date_range" ? [{ name: parameter.name, column: parameter.column }] : [],
  );
  if (rangeParam !== undefined) {
    const named = ranges.find((parameter) => parameter.name === rangeParam);
    if (named === undefined) {
      throw comparisonProblem(`${path}/rangeParam`, "range_param_unknown", { name: rangeParam });
    }
    return named;
  }
  const [only, other] = ranges;
  if (only === undefined) throw comparisonProblem(path, "range_param_missing");
  if (other !== undefined) {
    throw comparisonProblem(path, "range_param_ambiguous", {
      names: ranges.map((parameter) => parameter.name),
    });
  }
  return only;
}

// ── El calendario propio ───────────────────────────────────────────────────────────────

/**
 * Lee el calendario de un resultado de su dataset y lo revisa para un rango. `path` es la ruta
 * que nombra la regla; cada problema cuelga de `<path>/calendar`.
 */
export function readCalendar(
  result: Pick<QueryResult, "columns" | "rows" | "truncated">,
  rule: CalendarAlignmentRule,
  range: DateRange,
  path: string,
): CalendarAlignment {
  const base = `${path}/calendar`;
  if (result.truncated) throw comparisonProblem(base, "calendar_truncated");
  const column = (name: string): number => {
    const found = result.columns.flatMap((c: ResultColumn, index) =>
      c.name === name ? [{ column: c, index }] : [],
    );
    const [only, other] = found;
    if (only === undefined || other !== undefined) {
      throw comparisonProblem(base, "calendar_column_missing", { column: name });
    }
    if (only.column.masked === true) {
      throw comparisonProblem(base, "calendar_masked", { column: name });
    }
    if (only.column.type !== "date") {
      throw comparisonProblem(base, "calendar_wrong_type", {
        column: name,
        type: only.column.type,
      });
    }
    return only.index;
  };
  const date = column(rule.dateColumn);
  const compareTo = column(rule.compareColumn);
  const check = checkCalendar(
    result.rows.map((row) => ({ date: row[date], compareTo: row[compareTo] })),
    range,
    { date: rule.dateColumn, compareTo: rule.compareColumn },
  );
  if (!check.ok) {
    throw comparisonError(
      check.problems.map((p: CalendarProblem) => ({ ...p, path: `${base}${p.path}` })),
    );
  }
  return check.alignment;
}
