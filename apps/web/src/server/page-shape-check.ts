/**
 * What in a shape depends on the real columns of the dataset, asked to the shape engine (ADR 0177).
 * Here there is no type rule: `shapeResult` is run over the columns of the published version,
 * without rows, and if the shape compares, the comparison engine: `compareMeasure` against another
 * measure; `pickRangeParam` and `comparePeriod` against another period. What the engine rejects is
 * not published. A new rule of the engine holds on publishing without touching this file.
 *
 * It reads no data: the rows the engine sees are none or an invented one (below,
 * `DATETIME_PROBES`).
 *
 * The engine stops at the first problem and does not say where it is. The path is located by
 * running the shape again in parts. If the whole shape fails and no part explains it, the problem
 * comes out all the same, on the whole shape: publishing never stays green with the engine red.
 */
import {
  type DatasetColumn,
  type DatasetColumnType,
  type DatasetParameter,
  GRANULARITIES,
  groupLevel,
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
 * What a formula may have wrong against the real columns (ADR 0274). It goes with `formula_` in front:
 * `wrong_type` and others already say something about the rest of the shape.
 */
export const FORMULA_REASONS = FORMULA_PROBLEM_REASONS.map(
  (reason): `formula_${FormulaProblemReason}` => `formula_${reason}`,
);

/**
 * With what reason each problem of the engine comes out. A new one does not compile until it is
 * here.
 */
const REASONS = {
  wrong_type: "wrong_type",
  invalid_value: "invalid_value",
  duplicate_field: "duplicate_field",
  // The rest are said earlier by `validatePage` or the column check, or depend on who looks. If the
  // engine gets to give one on publishing, it comes out unlocated, with its name in
  // `params.problem`.
  unknown_field: "shape_not_applicable",
  ambiguous_field: "shape_not_applicable",
  field_masked: "shape_not_applicable",
  unknown_variable: "shape_not_applicable",
  // With the cause in sight its own reason comes out (`FORMULA_REASONS`).
  invalid_formula: "shape_not_applicable",
  rest_needs_measures: "shape_not_applicable",
  sort_by_cumulative: "shape_not_applicable",
  truncated_input: "shape_not_applicable",
} as const satisfies Record<ShapeProblem, string>;

/**
 * What the comparison engine rejects because of the columns and parameters of the dataset. Another
 * problem of its own comes out unlocated, with its name in `params.problem`: publishing does not
 * stay green with the comparison red.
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
  /** A variable that filters columns without any value in common (`commonValueProblems`). */
  | "no_common_value";

export interface ShapeCheckProblem {
  readonly path: readonly PropertyKey[];
  readonly reason: ShapeCheckReason;
  readonly params: ComparisonProblem["params"];
}

/** A filter by a variable and the test values of that variable its column admits. */
export interface VariableUse {
  readonly variable: string;
  readonly path: readonly PropertyKey[];
  /** `name` and `actual` of the filter, for the problem. */
  readonly params: ComparisonProblem["params"];
  /** Positions in the list of test values, which is the same on each use of the variable. */
  readonly accepted: ReadonlySet<number>;
}

/**
 * The language and zone of the workspace, which the engine asks for to sort and to cut the days, and its
 * currency: that of an amount that does not name its own.
 */
export type ShapeSettings = Pick<ShapeContext, "locale" | "timezone"> & {
  readonly currency: string;
};

type Data = NonNullable<PageWidget["data"]>;
type Result = Pick<Data, "shape" | "slots" | "compare">;

export interface ShapeCheck {
  readonly problems: readonly ShapeCheckProblem[];
  /**
   * Each run the engine applied, one for each candidate of the field variables: from there come the
   * types that reach the slots. Empty if the shape is not applied.
   */
  readonly applied: readonly ShapedResult[];
  /**
   * Only the filters by variable that some value makes serve; the rest already have their problem.
   */
  readonly uses: readonly VariableUse[];
  /** The filters on a `datetime` that some row form lets apply (`rowFormProblems`). */
  readonly rowForms: readonly RowFormUse[];
}

/**
 * A filter on a `datetime` and the row forms it admits: instant, clock time or both (positions in
 * `DATETIME_PROBES`). A column delivers only one of the two on the whole page.
 */
export interface RowFormUse {
  readonly field: string;
  readonly path: readonly PropertyKey[];
  /** `name`, `actual` and `variable` of the filter, for the problem. */
  readonly params: ComparisonProblem["params"];
  readonly accepted: ReadonlySet<number>;
}

/** What is known of the widget and is not in the shape. */
export interface ShapeCheckInput {
  readonly columns: readonly DatasetColumn[];
  /**
   * Those of the published version: the comparison against another period chooses its range there.
   */
  readonly parameters: readonly DatasetParameter[];
  readonly settings: ShapeSettings;
  /** What also has to travel (the chosen point and the options): the comparison counts it. */
  readonly keep: readonly string[];
}

interface Failure {
  readonly problem: ShapeProblem;
  readonly field?: string | undefined;
  /** With `invalid_formula`, what is wrong. */
  readonly cause?: string | undefined;
}

type Run = { ok: true; result: ShapedResult } | ({ ok: false } & Failure);

// ── The test values ──────────────────────────────────────────────────────────────

const DAY = "2026-01-01";
const INSTANT = `${DAY}T00:00:00Z`;
const CLOCK_TIME = `${DAY}T00:00:00`;

/**
 * Texts a person could write, one for each form of value the engine reads from a text. If one is
 * missing, publishing rejects a filter that a value would make serve; the test that ties this check
 * to the engine looks for it with its own list, for each column type.
 */
const TEXT_SAMPLES = ["a", "1", DAY, "00:00:00", INSTANT, CLOCK_TIME] as const;

/**
 * The value of a variable arrives on looking at the page. Here it is asked whether some value of
 * its type lets the filter apply. With a written default value it is asked about that one, which is
 * the one whoever opens the page sees. Date ones are relative to today: they are tested with any
 * date.
 *
 * The list depends only on the variable, not on the filter: that way it can be asked whether one
 * same value serves all the filters that use it. That is why the test lists have two elements,
 * which is what `between` asks for and `in` also admits.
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
    // No filter admits them (`FILTER_VARIABLE_TYPES`).
    case "comparison":
    case "field":
      return [];
  }
}

/**
 * A `datetime` arrives as instant (with `Z`) or as clock time, and the engine only sees which it is
 * on reading a row: without rows, a filter that asks for one and another that asks for the other
 * would pass. That is why each filter on a `datetime` is also run with an invented row of each
 * form. The date is the last of the calendar, so `between` gets to look at its two ends.
 */
const DATETIME_PROBES = ["9999-12-31T23:59:59Z", "9999-12-31T23:59:59"] as const;

/**
 * The range with which the comparison against another period is planned. Without rows no date is
 * paired: any serves.
 */
const PROBE_RANGE = { from: DAY, to: DAY } as const;

// ── The check ────────────────────────────────────────────────────────────────────────

export function checkShape(
  page: Page,
  result: Result,
  { columns, parameters, settings: space, keep }: ShapeCheckInput,
  at: readonly PropertyKey[],
): ShapeCheck {
  const formulas = (result.shape?.calculated ?? []).filter((c) => c.op === "formula");
  // Knowing the type of each variable is enough to check a formula: unchosen, it counts as empty.
  const unchosen = Object.fromEntries(
    formulas.flatMap((c) => namesIn(c.formula).variables.map(({ name }) => [name, null] as const)),
  );
  const settings: Pick<ShapeContext, "locale" | "timezone" | "weekStart" | "formulas"> = {
    locale: space.locale,
    timezone: space.timezone,
    // Without rows, the day a week starts on does not change what is checked.
    weekStart: 1,
    // A dataset may bring a thousand columns and a page, thousands of shapes: it is only built if
    // needed.
    ...(formulas.length === 0
      ? {}
      : {
          formulas: {
            // Without rows, neither the day nor the week change what is checked.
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

  // ── The filters, one by one: that way each one that does not serve comes out with its path ──
  const uses: VariableUse[] = [];
  /**
   * The filters on a `datetime` and the row forms they admit: they are crossed over the whole page.
   */
  const rowForms: RowFormUse[] = [];
  filters?.forEach((filter, i) => {
    const path = [...shapeAt, "filters", i];
    const variable =
      "value" in filter && filter.value.kind === "variable" ? filter.value.name : undefined;
    const declared = variable === undefined ? undefined : page.variables[variable];
    const candidates = declared === undefined ? [undefined] : variableCandidates(declared);
    const probes: readonly (string | null)[] =
      types.get(filter.field) === "datetime" ? DATETIME_PROBES : [null];
    // A filter only looks at its column: that way testing it does not cost more with a wide
    // dataset.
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

  // ── The rest of the shape, with each candidate of the field variables ──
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
  // There is no need to cross the variables: the engine checks each chosen field on its own. It
  // advances in all at once and each candidate of each one is tested at least once.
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
    // With each candidate: which measures are left to compare depends on what was chosen.
    if (!compares(fields)) break;
  }
  return { problems, applied: problems.length === 0 ? applied : [], uses, rowForms };

  /** If the shape compares, the comparison engine also has to apply it. */
  function compares(fields: NonNullable<ShapeContext["fields"]>): boolean {
    if (compare === undefined) return true;
    const empty = { columns: input, rows: [], truncated: false };
    const common = {
      context: { ...settings, variables: unchosen, fields },
      datasetMeasures,
      // The path of the engine comes out relative to `compare`.
      path: "",
    };
    const against = compare.against;
    if (against.kind === "measure") {
      return applies(() =>
        compareMeasure(
          {
            ...common,
            request: { ...withoutFilters, compare, keep },
            // Only the comparison against another period looks at it.
            rangeColumn: null,
          },
          empty,
          against.field,
        ),
      );
    }
    // Against another period, with any alignment: without rows, what its column rules look at does
    // not depend on which (that of the calendar depends on its rows: ADR 0177).
    const range = attempt(
      () => pickRangeParam(parameters, compare.rangeParam, ""),
      // A `rangeParam` that is not a range of the dataset was already said by the parameter check.
      (reason) => reason !== "range_param_unknown",
    );
    if (!range.ok) return false;
    // The filters go whole: one on a date clips the other period. A variable that filters goes with
    // a value its column admits, as whoever looks at the page would choose it.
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
   * Runs the comparison engine and notes what it rejects. `report` says whether a rejection is
   * noted (`false`: it is already said).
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
      // With a value the filter admits, the shape was already applied without the comparison: if
      // here it rejects it, it is said unlocated and it is not published.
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
   * A value for each variable that filters this shape: the first of its test values that all its
   * filters admit. `null` if some has none: that already has its problem.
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
    // A filter that is not applied with any value leaves no use: there is no value to give it.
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

  /** Where what the engine rejected is: the shape, in parts and in their order. */
  function locate(failure: Failure, fields: NonNullable<ShapeContext["fields"]>): void {
    const found = problems.length;
    // A level over a column that is not a date: it says which entry (ADR 0330).
    rest.groupBy?.forEach((entry, i) => {
      if (groupLevel(entry) === null) return;
      const outcome = run({ shape: { groupBy: [entry] }, slots: {} });
      if (!outcome.ok) report([...shapeAt, "groupBy", i], outcome);
    });
    if (problems.length > found) return;
    // The measures do not depend on each other: all those that fail come out.
    rest.measures?.forEach((measure, i) => {
      const outcome = run({ shape: { measures: [measure] }, slots: {} });
      if (!outcome.ok) report([...shapeAt, "measures", i, "field"], outcome);
    });
    if (problems.length > found) return;
    const entry = {
      ...(rest.groupBy === undefined ? {} : { groupBy: rest.groupBy }),
      ...(rest.measures === undefined ? {} : { measures: rest.measures }),
    };
    // A calculated one may use the previous ones: they are added one at a time and the first that
    // fails counts.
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
    // An order is only blamed if the unsorted shape does apply.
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
    // The last resort: no part explains it on its own.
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
 * A `datetime` column delivers instants or clock times, not both, and it is the same in all the
 * widgets and results that read that dataset. If no form serves all the filters on the column, one
 * shows its error with any row (`invalid_value` of the engine). The problem goes on each filter
 * that does not admit what the previous ones admit, in page order. `dataset` is the dataset id, not
 * the alias: two aliases may name the same one.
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
 * A variable has a single value on the whole page: if none serves all the filters that use it, on
 * choosing it one shows its error. The problem goes on the first filter that leaves the previous
 * ones without values, one per variable.
 */
export function commonValueProblems(uses: readonly VariableUse[]): ShapeCheckProblem[] {
  /** `null`: the variable already has its problem. */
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
