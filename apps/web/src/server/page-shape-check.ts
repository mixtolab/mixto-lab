/**
 * Lo que de una forma depende de las columnas reales del dataset, preguntado al motor de forma
 * (ADR 0177). Aquí no hay ninguna regla de tipos: se corre `shapeResult` sobre las columnas de
 * la versión publicada, sin filas, y si la forma compara, el motor de comparación: `compareMeasure`
 * contra otra medida; `pickRangeParam` y `comparePeriod` contra otro período. Lo que el motor
 * rechaza no se publica. Una regla nueva del motor vale al publicar sin tocar este archivo.
 *
 * No lee datos: las filas que ve el motor son ninguna o una inventada (abajo, `DATETIME_PROBES`).
 *
 * El motor se detiene en el primer problema y no dice dónde está. La ruta se ubica corriendo otra
 * vez la forma por partes. Si la forma entera falla y ninguna parte lo explica, el problema sale
 * igual, sobre la forma entera: publicar nunca queda en verde con el motor en rojo.
 */
import {
  type DatasetColumn,
  type DatasetColumnType,
  type DatasetParameter,
  GRANULARITIES,
  isAppError,
  type Page,
  type PageVariable,
  type PageWidget,
} from "@mixto/core";
import { FORMULA_PROBLEM_REASONS, type FormulaProblemReason, namesIn } from "@mixto/core/formula";
import {
  type CompareInput,
  type ComparisonProblem,
  compareMeasure,
  comparePeriod,
  pickRangeParam,
  planShift,
  type ShapeContext,
  type ShapedResult,
  type ShapeProblem,
  type ShapeRequest,
  shapeResult,
} from "@mixto/query";
import { formulaColumns, variableTypesOf } from "./formula-context";

/**
 * Lo que una fórmula puede tener mal contra las columnas de verdad (ADR 0274). Va con `formula_` delante:
 * `wrong_type` y otras ya dicen algo de lo demás de la forma.
 */
export const FORMULA_REASONS = FORMULA_PROBLEM_REASONS.map(
  (reason): `formula_${FormulaProblemReason}` => `formula_${reason}`,
);

/** Con qué razón sale cada problema del motor. Uno nuevo no compila hasta que esté aquí. */
const REASONS = {
  wrong_type: "wrong_type",
  invalid_value: "invalid_value",
  duplicate_field: "duplicate_field",
  // Los demás los dice antes `validatePage` o la revisión de columnas, o dependen de quién mira.
  // Si el motor llega a dar uno al publicar, sale sin ubicar, con su nombre en `params.problem`.
  unknown_field: "shape_not_applicable",
  ambiguous_field: "shape_not_applicable",
  field_masked: "shape_not_applicable",
  unknown_variable: "shape_not_applicable",
  // Con la causa a la vista sale su propia razón (`FORMULA_REASONS`).
  invalid_formula: "shape_not_applicable",
  rest_needs_measures: "shape_not_applicable",
  sort_by_cumulative: "shape_not_applicable",
  truncated_input: "shape_not_applicable",
} as const satisfies Record<ShapeProblem, string>;

/**
 * Lo que el motor de comparación rechaza por las columnas y los parámetros del dataset. Otro
 * problema suyo sale sin ubicar, con su nombre en `params.problem`: publicar no queda en verde con
 * la comparación en rojo.
 */
const COMPARISON_REASONS = [
  "against_not_numeric",
  "nothing_to_compare",
  "range_param_missing",
  "range_param_ambiguous",
  "date_filter_not_comparable",
  "date_dimension_ambiguous",
  "date_dimension_unproven",
  "date_dimension_not_range",
] as const;

export type ShapeCheckReason =
  | (typeof REASONS)[ShapeProblem]
  | (typeof FORMULA_REASONS)[number]
  | (typeof COMPARISON_REASONS)[number]
  /** Una variable que filtra columnas sin ningún valor en común (`commonValueProblems`). */
  | "no_common_value";

export interface ShapeCheckProblem {
  readonly path: readonly PropertyKey[];
  readonly reason: ShapeCheckReason;
  readonly params: ComparisonProblem["params"];
}

/** Un filtro por una variable y los valores de prueba de esa variable que su columna admite. */
export interface VariableUse {
  readonly variable: string;
  readonly path: readonly PropertyKey[];
  /** `name` y `actual` del filtro, para el problema. */
  readonly params: ComparisonProblem["params"];
  /** Posiciones en la lista de valores de prueba, que es la misma en cada uso de la variable. */
  readonly accepted: ReadonlySet<number>;
}

/**
 * El idioma y la zona del espacio, que el motor pide para ordenar y para cortar los días, y su moneda: la de
 * un monto que no nombra la suya.
 */
export type ShapeSettings = Pick<ShapeContext, "locale" | "timezone"> & {
  readonly currency: string;
};

type Data = NonNullable<PageWidget["data"]>;
type Result = Pick<Data, "shape" | "slots" | "compare">;

export interface ShapeCheck {
  readonly problems: readonly ShapeCheckProblem[];
  /**
   * Cada corrida que el motor aplicó, una por cada candidato de las variables de campo: de ahí
   * salen los tipos que llegan a las ranuras. Vacío si la forma no se aplica.
   */
  readonly applied: readonly ShapedResult[];
  /** Solo los filtros por variable que algún valor hace servir; los demás ya tienen su problema. */
  readonly uses: readonly VariableUse[];
  /** Los filtros sobre un `datetime` que alguna forma de fila deja aplicar (`rowFormProblems`). */
  readonly rowForms: readonly RowFormUse[];
}

/**
 * Un filtro sobre un `datetime` y las formas de fila que admite: instante, hora de reloj o las dos
 * (posiciones en `DATETIME_PROBES`). Una columna entrega una sola de las dos en toda la página
 *.
 */
export interface RowFormUse {
  readonly field: string;
  readonly path: readonly PropertyKey[];
  /** `name`, `actual` y `variable` del filtro, para el problema. */
  readonly params: ComparisonProblem["params"];
  readonly accepted: ReadonlySet<number>;
}

/** Lo que se sabe del widget y no está en la forma. */
export interface ShapeCheckInput {
  readonly columns: readonly DatasetColumn[];
  /** Los de la versión publicada: la comparación contra otro período elige ahí su rango. */
  readonly parameters: readonly DatasetParameter[];
  readonly settings: ShapeSettings;
  /** Lo que además tiene que viajar (el punto elegido y las opciones): la comparación lo cuenta. */
  readonly keep: readonly string[];
}

interface Failure {
  readonly problem: ShapeProblem;
  readonly field?: string | undefined;
  /** Con `invalid_formula`, qué tiene mal. */
  readonly cause?: string | undefined;
}

type Run = { ok: true; result: ShapedResult } | ({ ok: false } & Failure);

// ── Los valores de prueba ──────────────────────────────────────────────────────────────

const DAY = "2026-01-01";
const INSTANT = `${DAY}T00:00:00Z`;
const CLOCK_TIME = `${DAY}T00:00:00`;

/**
 * Textos que una persona podría escribir, uno por cada forma de valor que el motor lee de un texto.
 * Si falta uno, publicar rechaza un filtro que un valor sí haría servir; la prueba que ata esta
 * revisión con el motor lo busca con su propia lista, por cada tipo de columna.
 */
const TEXT_SAMPLES = ["a", "1", DAY, "00:00:00", INSTANT, CLOCK_TIME] as const;

/**
 * El valor de una variable llega al mirar la página. Aquí se pregunta si algún valor de su tipo
 * deja aplicar el filtro. Con un valor por defecto escrito se pregunta por ese, que es el que ve
 * quien abre la página. Los de fecha son relativos a hoy: se prueban con una fecha cualquiera.
 *
 * La lista depende solo de la variable, no del filtro: así se puede preguntar si un mismo valor
 * sirve a todos los filtros que la usan. Por eso las listas de prueba tienen dos elementos, que es
 * lo que pide `between` y que `in` también admite.
 */
function variableCandidates(variable: PageVariable): readonly unknown[] {
  switch (variable.type) {
    case "text":
    case "choice":
      return variable.default ? [variable.default] : TEXT_SAMPLES;
    case "number":
      return [variable.default ?? 1];
    case "boolean":
      return [variable.default ?? true];
    case "granularity":
      return variable.default ? [variable.default] : GRANULARITIES;
    case "date":
      return [DAY];
    case "date_range":
      return [[DAY, DAY]];
    case "list": {
      if (variable.default && variable.default.length > 0) return [variable.default];
      const items: readonly unknown[] = variable.itemType === "number" ? [1] : TEXT_SAMPLES;
      return items.map((v) => [v, v]);
    }
    // Ningún filtro las admite (`FILTER_VARIABLE_TYPES`).
    case "comparison":
    case "field":
      return [];
  }
}

/**
 * Un `datetime` llega como instante (con `Z`) o como hora de reloj, y el motor solo ve cuál es al
 * leer una fila: sin filas, un filtro que pide uno y otro que pide el otro pasarían. Por eso cada
 * filtro sobre un `datetime` se corre además con una fila inventada de cada forma. La fecha es la
 * última del calendario, así `between` llega a mirar sus dos extremos.
 */
const DATETIME_PROBES = ["9999-12-31T23:59:59Z", "9999-12-31T23:59:59"] as const;

/**
 * El rango con que se planea la comparación contra otro período. Sin filas no se empareja ninguna
 * fecha: sirve cualquiera.
 */
const PROBE_RANGE = { from: DAY, to: DAY } as const;

// ── La revisión ────────────────────────────────────────────────────────────────────────

export function checkShape(
  page: Page,
  result: Result,
  { columns, parameters, settings: space, keep }: ShapeCheckInput,
  at: readonly PropertyKey[],
): ShapeCheck {
  const formulas = (result.shape?.calculated ?? []).filter((c) => c.op === "formula");
  // De qué tipo es cada variable basta para revisar una fórmula: sin elegir, vale vacío.
  const unchosen = Object.fromEntries(
    formulas.flatMap((c) => namesIn(c.formula).variables.map(({ name }) => [name, null] as const)),
  );
  const settings: Pick<ShapeContext, "locale" | "timezone" | "formulas"> = {
    locale: space.locale,
    timezone: space.timezone,
    // Un dataset puede traer mil columnas y una página, miles de formas: solo se arma si hace falta.
    ...(formulas.length === 0
      ? {}
      : {
          formulas: {
            // Sin filas, ni el día ni la semana cambian lo que se revisa.
            today: DAY,
            weekStart: 1,
            columns: formulaColumns(columns, columns, space.currency),
            variables: variableTypesOf(page.variables),
          },
        }),
  };
  const input = columns.map(({ name, type }) => ({ name, type }));
  const datasetMeasures = new Set(columns.filter((c) => c.role === "measure").map((c) => c.name));
  const types = new Map<string, DatasetColumnType>(input.map((c) => [c.name, c.type]));
  const run = (
    request: ShapeRequest,
    fields: ShapeContext["fields"] = {},
    variables: ShapeContext["variables"] = {},
    rows: readonly (readonly (string | null)[])[] = [],
    over: typeof input = input,
  ): Run => {
    try {
      const shaped = shapeResult({ columns: over, rows, truncated: false }, request, {
        ...settings,
        variables: { ...unchosen, ...variables },
        fields,
      });
      return { ok: true, result: shaped };
    } catch (error) {
      if (!isAppError(error) || error.details.reason !== "shape_not_applicable") throw error;
      const { problem, field, cause } = error.details;
      return {
        ok: false,
        problem: problem as ShapeProblem,
        field: typeof field === "string" ? field : undefined,
        cause: typeof cause === "string" ? cause : undefined,
      };
    }
  };

  const problems: ShapeCheckProblem[] = [];
  const report = (
    path: readonly PropertyKey[],
    { problem, field, cause }: Failure,
    extra: Record<string, string> = {},
  ) => {
    const formula =
      problem === "invalid_formula"
        ? FORMULA_REASONS.find((known) => known === `formula_${cause}`)
        : undefined;
    const reason = formula ?? REASONS[problem];
    problems.push({
      path,
      reason,
      params: {
        ...(field === undefined ? {} : { name: field }),
        ...(reason === "shape_not_applicable" ? { problem } : {}),
        ...extra,
      },
    });
  };
  const shapeAt = [...at, "shape"];
  const { filters, ...rest } = result.shape ?? {};

  // ── Los filtros, uno por uno: así cada uno que no sirve sale con su ruta ──
  const uses: VariableUse[] = [];
  /** Los filtros sobre un `datetime` y las formas de fila que admiten: se cruzan en toda la página. */
  const rowForms: RowFormUse[] = [];
  filters?.forEach((filter, i) => {
    const path = [...shapeAt, "filters", i];
    const variable =
      "value" in filter && filter.value.kind === "variable" ? filter.value.name : undefined;
    const declared = variable === undefined ? undefined : page.variables[variable];
    const candidates = declared === undefined ? [undefined] : variableCandidates(declared);
    const probes: readonly (string | null)[] =
      types.get(filter.field) === "datetime" ? DATETIME_PROBES : [null];
    // Un filtro solo mira su columna: así probarlo no cuesta más con un dataset ancho.
    const own = input.filter((c) => c.name === filter.field);
    const accepted = new Set<number>();
    const values = new Set<number>();
    let failed: Failure | undefined;
    for (const [position, value] of candidates.entries()) {
      probes.forEach((probe, kind) => {
        const rows = probe === null ? [] : [[probe]];
        const variables = variable === undefined ? {} : { [variable]: value };
        const outcome = run({ shape: { filters: [filter] }, slots: {} }, {}, variables, rows, own);
        if (outcome.ok) {
          accepted.add(kind);
          values.add(position);
        } else failed ??= outcome;
      });
    }
    const about: Record<string, string> = {
      ...(variable === undefined ? {} : { variable }),
      ...(types.has(filter.field) ? { actual: types.get(filter.field) as string } : {}),
    };
    if (accepted.size === 0) {
      if (failed) report([...path, "value"], failed, about);
      return;
    }
    if (variable !== undefined) {
      uses.push({
        variable,
        path: [...path, "value"],
        params: { name: filter.field, ...about },
        accepted: values,
      });
    }
    if (probes.length > 1) {
      rowForms.push({
        field: filter.field,
        path: [...path, "value"],
        params: { name: filter.field, ...about },
        accepted,
      });
    }
  });

  // ── Lo demás de la forma, con cada candidato de las variables de campo ──
  const choices = new Map<string, readonly string[]>();
  for (const ref of [
    ...(rest.sort?.map((s) => s.field) ?? []),
    ...Object.values(result.slots).flat(),
  ]) {
    if (typeof ref === "string") continue;
    const variable = page.variables[ref.name];
    if (variable?.type === "field") {
      choices.set(
        ref.name,
        variable.choices.map((c) => c.field),
      );
    }
  }
  // No hace falta cruzar las variables: el motor revisa cada campo elegido por su cuenta. Se
  // avanza en todas a la vez y cada candidato de cada una se prueba al menos una vez.
  const rounds = Math.max(1, ...[...choices.values()].map((c) => c.length));
  const compare = result.compare;
  const withoutFilters = {
    ...(result.shape === undefined ? {} : { shape: rest }),
    slots: result.slots,
  };
  const withFilters = {
    ...(result.shape === undefined ? {} : { shape: result.shape }),
    slots: result.slots,
  };
  const applied: ShapedResult[] = [];
  for (let round = 0; round < rounds; round += 1) {
    const fields = Object.fromEntries(
      [...choices].map(([name, list]) => [
        name,
        { value: list[Math.min(round, list.length - 1)], choices: list },
      ]),
    );
    const whole = run(
      {
        ...(result.shape === undefined ? {} : { shape: rest }),
        slots: result.slots,
        ...(compare === undefined ? {} : { compare }),
      },
      fields,
    );
    if (!whole.ok) {
      locate(whole, fields);
      return { problems, applied: [], uses, rowForms };
    }
    applied.push(whole.result);
    // Con cada candidato: de lo elegido depende qué medidas quedan para comparar.
    if (!compares(fields)) break;
  }
  return { problems, applied: problems.length === 0 ? applied : [], uses, rowForms };

  /** Si la forma compara, el motor de comparación también tiene que aplicarla. */
  function compares(fields: NonNullable<ShapeContext["fields"]>): boolean {
    if (compare === undefined) return true;
    const empty = { columns: input, rows: [], truncated: false };
    const common = {
      context: { ...settings, variables: unchosen, fields },
      datasetMeasures,
      // La ruta del motor sale relativa a `compare`.
      path: "",
    };
    const against = compare.against;
    if (against.kind === "measure") {
      return applies(() =>
        compareMeasure(
          {
            ...common,
            request: { ...withoutFilters, compare, keep },
            // Solo lo mira la comparación contra otro período.
            rangeColumn: null,
          },
          empty,
          against.field,
        ),
      );
    }
    // Contra otro período, con cualquier alineación: sin filas, lo que miran sus reglas de columnas
    // no depende de cuál (la del calendario depende de sus filas: ADR 0177).
    const range = attempt(
      () => pickRangeParam(parameters, compare.rangeParam, ""),
      // Un `rangeParam` que no es un rango del dataset ya lo dijo la revisión de parámetros.
      (reason) => reason !== "range_param_unknown",
    );
    if (!range.ok) return false;
    // Los filtros van enteros: uno sobre una fecha recorta el otro período. Una variable que
    // filtra va con un valor que su columna admite, como lo elegiría quien mira la página.
    const variables = filterValues();
    if (variables === null) return true;
    const period: CompareInput = {
      ...common,
      context: { ...common.context, variables: { ...unchosen, ...variables } },
      request: { ...withFilters, compare, keep },
      rangeColumn: range.value.column,
    };
    return applies(() =>
      comparePeriod(period, empty, empty, planShift({ kind: "previous_period" }, PROBE_RANGE)),
    );
  }

  function applies(apply: () => unknown): boolean {
    return attempt(apply).ok;
  }

  /**
   * Corre el motor de comparación y anota lo que rechaza. `report` dice si un rechazo se anota
   * (`false`: ya está dicho).
   */
  function attempt<T>(
    apply: () => T,
    report: (reason: string) => boolean = () => true,
  ): { ok: true; value: T } | { ok: false } {
    try {
      return { ok: true, value: apply() };
    } catch (error) {
      if (!isAppError(error)) throw error;
      const why = error.details.reason;
      // Con un valor que el filtro admite, la forma ya se aplicó sin la comparación: si aquí la
      // rechaza, se dice sin ubicar y no se publica.
      if (why === "shape_not_applicable") {
        const { problem, field } = error.details;
        problems.push({
          path: [...at, "compare"],
          reason: "shape_not_applicable",
          params: {
            problem: String(problem),
            ...(typeof field === "string" ? { name: field } : {}),
          },
        });
        return { ok: false };
      }
      if (why !== "comparison_not_applicable") throw error;
      const [found] = error.details.problems as readonly ComparisonProblem[];
      if (found === undefined) throw error;
      if (!report(found.reason)) return { ok: false };
      const reason = COMPARISON_REASONS.find((known) => known === found.reason);
      problems.push({
        path: [...at, "compare", ...found.path.split("/").slice(1)],
        reason: reason ?? "shape_not_applicable",
        params: {
          ...found.params,
          ...(reason === undefined ? { problem: found.reason } : {}),
        },
      });
      return { ok: false };
    }
  }

  /**
   * Un valor por cada variable que filtra esta forma: el primero de sus valores de prueba que
   * admiten todos sus filtros. `null` si alguna no tiene ninguno: eso ya tiene su problema.
   */
  function filterValues(): Record<string, unknown> | null {
    const out: Record<string, unknown> = {};
    for (const name of new Set(uses.map((use) => use.variable))) {
      const declared = page.variables[name];
      const own = uses.filter((use) => use.variable === name);
      const candidates = declared === undefined ? [] : variableCandidates(declared);
      const position = candidates.findIndex((_, i) => own.every((use) => use.accepted.has(i)));
      if (position < 0) return null;
      out[name] = candidates[position];
    }
    // Un filtro que no se aplica con ningún valor no deja un uso: no hay valor que darle.
    for (const filter of filters ?? []) {
      if (
        "value" in filter &&
        filter.value.kind === "variable" &&
        !Object.hasOwn(out, filter.value.name)
      ) {
        return null;
      }
    }
    return out;
  }

  /** Dónde está lo que el motor rechazó: la forma, por partes y en su orden. */
  function locate(failure: Failure, fields: NonNullable<ShapeContext["fields"]>): void {
    const found = problems.length;
    // Las medidas no dependen unas de otras: salen todas las que fallan.
    rest.measures?.forEach((measure, i) => {
      const outcome = run({ shape: { measures: [measure] }, slots: {} });
      if (!outcome.ok) report([...shapeAt, "measures", i, "field"], outcome);
    });
    if (problems.length > found) return;
    const entry = {
      ...(rest.groupBy === undefined ? {} : { groupBy: rest.groupBy }),
      ...(rest.measures === undefined ? {} : { measures: rest.measures }),
    };
    // Un calculado puede usar los anteriores: se suman de a uno y vale el primero que falla.
    const calculated = rest.calculated ?? [];
    for (const [i, spec] of calculated.entries()) {
      const outcome = run({
        shape: { ...entry, calculated: calculated.slice(0, i + 1) },
        slots: {},
      });
      if (outcome.ok) continue;
      const inputs: [string, string][] =
        spec.op === "ratio"
          ? [
              ["numerator", spec.numerator],
              ["denominator", spec.denominator],
            ]
          : spec.op === "formula"
            ? [["formula", spec.name]]
            : [["field", spec.field]];
      const key =
        outcome.problem === "duplicate_field"
          ? "name"
          : (inputs.find(([, name]) => name === outcome.field)?.[0] ?? "name");
      report([...shapeAt, "calculated", i, key], outcome);
      return;
    }
    // Solo se culpa a un orden si la forma sin ordenar sí se aplica.
    const unsorted = run({
      shape: { ...entry, ...(rest.calculated === undefined ? {} : { calculated }) },
      slots: {},
    });
    const sorts = unsorted.ok ? (rest.sort ?? []) : [];
    sorts.forEach((sort, j) => {
      const outcome = run(
        {
          shape: {
            ...entry,
            ...(rest.calculated === undefined ? {} : { calculated }),
            sort: [sort],
          },
          slots: {},
        },
        fields,
      );
      if (outcome.ok) return;
      report(
        [...shapeAt, "sort", j, "field"],
        outcome,
        typeof sort.field === "string" ? {} : { variable: sort.field.name },
      );
    });
    // El último recurso: ninguna parte lo explica sola.
    if (problems.length === found) {
      problems.push({
        path: result.shape === undefined ? at : shapeAt,
        reason: "shape_not_applicable",
        params: {
          problem: failure.problem,
          ...(failure.field === undefined ? {} : { name: failure.field }),
        },
      });
    }
  }
}

/**
 * Una columna `datetime` entrega instantes o horas de reloj, no las dos, y es la misma en todos los
 * widgets y resultados que leen ese dataset. Si ninguna forma sirve a todos los filtros sobre la
 * columna, alguno muestra su error con cualquier fila (`invalid_value` del motor). El problema va
 * en cada filtro que no admite lo que admiten los anteriores, en el orden de la página. `dataset`
 * es el id del dataset, no el alias: dos alias pueden nombrar el mismo.
 */
export function rowFormProblems(
  uses: readonly (RowFormUse & { readonly dataset: string })[],
): ShapeCheckProblem[] {
  const left = new Map<string, ReadonlySet<number>>();
  const problems: ShapeCheckProblem[] = [];
  for (const use of uses) {
    const key = JSON.stringify([use.dataset, use.field]);
    const before = left.get(key);
    const both = new Set([...use.accepted].filter((kind) => before?.has(kind) ?? true));
    if (both.size > 0) left.set(key, both);
    else problems.push({ path: use.path, reason: "invalid_value", params: use.params });
  }
  return problems;
}

/**
 * Una variable tiene un solo valor en toda la página: si ninguno sirve a todos los filtros que la
 * usan, al elegirlo alguno muestra su error. El problema va en el primer filtro que deja sin
 * valores a los anteriores, uno por variable.
 */
export function commonValueProblems(uses: readonly VariableUse[]): ShapeCheckProblem[] {
  /** `null`: la variable ya tiene su problema. */
  const left = new Map<string, ReadonlySet<number> | null>();
  const problems: ShapeCheckProblem[] = [];
  for (const use of uses) {
    const before = left.get(use.variable);
    if (before === null) continue;
    const both = new Set([...use.accepted].filter((value) => before?.has(value) ?? true));
    if (both.size > 0) left.set(use.variable, both);
    else {
      left.set(use.variable, null);
      problems.push({ path: use.path, reason: "no_common_value", params: use.params });
    }
  }
  return problems;
}
