/**
 * Which comparison a page result asks for, which parameter is shifted and what an own calendar says
 * (ADR 0162). All pure: the named rules arrive through the caller, and the calendar, already read.
 *
 * Nothing that fails changes to another comparison or is silently left uncompared: it is an error
 * with its path and its reason, like those of the page document (ADR 0151, point 4).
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
  /** The named rule does not exist in the workspace, or there is nowhere to read rules from. */
  | "rule_not_found"
  /** The variable asks for a rule the page does not name. */
  | "rule_not_in_page"
  /** The variable that says the comparison did not arrive. */
  | "unknown_variable"
  | "invalid_value"
  /** The dataset has no date range parameter: there is nothing to shift. */
  | "range_param_missing"
  /** It has more than one and the page does not say which. */
  | "range_param_ambiguous"
  /** The one the page names is not a range parameter of the dataset. */
  | "range_param_unknown"
  /** The range was left unchosen: there is nothing to shift against. */
  | "range_not_chosen"
  /** The period chosen is of another date of the model, and the common date is the one shifted. */
  | "range_of_another_date"
  /**
   * The dataset query does not apply the range parameter (it does not name it, or it goes in a
   * block that was left out): the two queries would be the same and the variation, false.
   */
  | "range_param_not_applied"
  /** The calendar does not exist in this workspace, or has no published version. */
  | "calendar_not_found"
  /** Whoever looks has no permission to read the calendar. */
  | "calendar_forbidden"
  /** Its query could not be run. `params.code` says the class of error. */
  | "calendar_failed"
  | "calendar_column_missing"
  | "calendar_wrong_type"
  /** One of its columns arrives empty because of the viewer's permissions. */
  | "calendar_masked"
  /** It arrived cut: it is not known what is missing. */
  | "calendar_truncated"
  /** The shape delivers no numeric measure to compare. */
  | "nothing_to_compare"
  /** The column compared against is not a number. */
  | "against_not_numeric"
  /** The shape filters by a date, and the filter would trim the other period. */
  | "date_filter_not_comparable"
  /** There is more than one date dimension: it is not known which goes through the rule. */
  | "date_dimension_ambiguous"
  /**
   * The shape groups by a date and the dataset does not say which column brings the date that
   * filters the range (`column: null`, ADR 0176): it cannot be proven that it is the one shifted.
   */
  | "date_dimension_unproven"
  /** The shape groups by a date that is not the range column: it is not the one shifted. */
  | "date_dimension_not_range"
  /** The result dates are not those of the range: it is not the date being shifted. */
  | "date_dimension_outside_range"
  /** Instants of the day next to it: the source does not cut days in the workspace's zone. */
  | "date_dimension_other_zone"
  /**
   * The stretches of the two periods (weeks, months) start on different days and none finds its
   * pair: months against so many days back.
   */
  | "date_stretches_not_aligned"
  /** Two rows with the same dimensions: it is not known which is compared with which. */
  | "duplicate_key"
  /** One of the two results arrived cut. */
  | "comparison_truncated"
  /** The calendar skips dates and the result does not bring the date to leave only the pairs. */
  | "calendar_not_contiguous"
  /** The dataset does not admit the shifted range. `params.problem` says why. */
  | "comparison_range_rejected"
  /**
   * Up to the same point (ADR 0312): the current figures already count something after today, which
   * the other period would not have.
   */
  | "data_after_today"
  /**
   * Between the two queries another version of the dataset was published or its connection changed.
   */
  | "dataset_changed"
  /** The access of whoever asks changed between the two queries. */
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

// ── What is compared ─────────────────────────────────────────────────────────────────────

/** The `compare` of a result, as the page document writes it. */
export type PageCompare = NonNullable<NonNullable<PageWidget["data"]>["compare"]>;

/**
 * The value of a comparison variable, or `undefined` if it is not one. It arrives from the web
 * address, which does not go through the document check: it is checked with the same schema, as if
 * it were the variable's default value.
 */
function comparisonValue(value: unknown) {
  if (value === null || value === undefined) return undefined;
  const parsed = pageVariableSchema.safeParse({ type: "comparison", default: value });
  return parsed.success && parsed.data.type === "comparison"
    ? (parsed.data.default ?? undefined)
    : undefined;
}

/** How the dates of a period comparison are aligned. */
export type PeriodAlignment =
  | { readonly kind: "previous_period" }
  | ShiftRule
  | (CalendarAlignmentRule & { readonly ruleName: string });

export type ResolvedComparison =
  /** Another column of the same result: nothing is shifted or queried. */
  | { readonly kind: "measure"; readonly field: string }
  | { readonly kind: "period"; readonly alignment: PeriodAlignment };

export interface ComparisonSources {
  /** The page variables already resolved. */
  readonly variables: Readonly<Record<string, unknown>>;
  /** The named rules the page names (`pageComparisonRuleNames`). */
  readonly pageRules: ReadonlySet<string>;
  /** The stored rule of that name in the workspace, or `undefined`. */
  readonly rule: (name: string) => ComparisonRule | undefined;
}

/** What a period is compared with, as the document or the value of a variable write it. */
export type ChosenPeriod = Exclude<PageCompare["against"], { kind: "measure" | "variable" }>;

/**
 * The period a page says to compare with, with what its variable has chosen, or `null` if it is
 * unchosen. `at` is the path of `against` in the document.
 */
export function chosenPeriod(
  against: Exclude<PageCompare["against"], { kind: "measure" }>,
  sources: Pick<ComparisonSources, "variables" | "pageRules">,
  at: string,
): ChosenPeriod | null {
  if (against.kind !== "variable") return against;
  const { name } = against;
  if (!Object.hasOwn(sources.variables, name)) {
    throw comparisonProblem(`${at}/name`, "unknown_variable", { name });
  }
  const value = sources.variables[name];
  if (value === null) return null;
  const chosen = comparisonValue(value);
  if (chosen === undefined) throw comparisonProblem(`${at}/name`, "invalid_value", { name });
  if (chosen.kind === "rule" && !sources.pageRules.has(chosen.name)) {
    throw comparisonProblem(`${at}/name`, "rule_not_in_page", { name: chosen.name });
  }
  return chosen;
}

/**
 * The comparison of a result, or `null` if the variable that decides it is unchosen. `path` is the
 * path of `compare` in the document.
 */
export function resolveComparison(
  compare: PageCompare,
  sources: ComparisonSources,
  path: string,
): ResolvedComparison | null {
  const against = compare.against;
  if (against.kind === "measure") return { kind: "measure", field: against.field };
  const chosen = chosenPeriod(against, sources, `${path}/against`);
  if (chosen === null) return null;
  const at = against.kind === "variable" ? `${path}/against/name` : `${path}/against`;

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

/** The shift of an alignment that is not a calendar. */
export function shiftOf(
  alignment: Exclude<PeriodAlignment, { kind: "calendar" }>,
  range: DateRange,
): ShiftRule {
  return alignment.kind === "shift" ? alignment : previousPeriodRule(range);
}

// ── The parameter being shifted ───────────────────────────────────────────────────────

/** The range parameter being shifted: its name and the column its definition says. */
export interface RangeParam {
  readonly name: string;
  /** The result column that brings the date that filters (ADR 0176), or `null`. */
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

// ── The own calendar ───────────────────────────────────────────────────────────────

/**
 * Reads the calendar of a result of its dataset and checks it for a range. `path` is the path that
 * names the rule; each problem hangs from `<path>/calendar`.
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
