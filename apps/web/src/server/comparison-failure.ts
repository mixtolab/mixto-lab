/**
 * What a page says when a comparison could not be made (ADR 0312). The error brings a path, a reason
 * and names of parameters and columns: that is for whoever builds the page. Whoever looks at it
 * receives one of a few causes, each with its text.
 */
import type { AppError, ErrorCode } from "@mixto/core";
import type { ComparisonProblemReason } from "@mixto/query";
import type { ComparisonFailure } from "@mixto/widgets";

/** Each reason has its cause: a new one does not compile until it is decided which. */
const OF_REASON: Readonly<Record<ComparisonProblemReason, ComparisonFailure>> = {
  rule_not_found: "rule",
  rule_not_in_page: "rule",
  unknown_variable: "rule",
  invalid_value: "rule",
  range_param_missing: "no_range",
  range_param_ambiguous: "no_range",
  range_param_unknown: "no_range",
  range_param_not_applied: "no_range",
  range_not_chosen: "range_not_chosen",
  range_of_another_date: "another_date",
  comparison_range_rejected: "range_rejected",
  calendar_forbidden: "no_access",
  calendar_masked: "no_access",
  calendar_not_found: "calendar",
  calendar_failed: "calendar",
  calendar_column_missing: "calendar",
  calendar_wrong_type: "calendar",
  calendar_truncated: "calendar",
  calendar_not_contiguous: "calendar",
  invalid_date: "calendar",
  missing_value: "calendar",
  duplicate_date: "calendar",
  missing_date: "calendar",
  out_of_range: "calendar",
  too_many_problems: "calendar",
  nothing_to_compare: "nothing_to_compare",
  against_not_numeric: "nothing_to_compare",
  date_filter_not_comparable: "dates",
  date_dimension_ambiguous: "dates",
  date_dimension_unproven: "dates",
  date_dimension_not_range: "dates",
  date_dimension_outside_range: "dates",
  date_dimension_other_zone: "dates",
  date_stretches_not_aligned: "dates",
  duplicate_key: "dates",
  comparison_truncated: "too_much_data",
  data_after_today: "after_today",
  dataset_changed: "changed",
  access_changed: "changed",
};

const OF_CODE: Partial<Record<ErrorCode, ComparisonFailure>> = {
  forbidden: "no_access",
  source_error: "source",
  rate_limited: "busy",
};

const isReason = (value: unknown): value is ComparisonProblemReason =>
  typeof value === "string" && Object.hasOwn(OF_REASON, value);

/** The cause of a failed comparison, or `undefined` if the error is not one of those foreseen. */
export function comparisonFailure({ code, details }: AppError): ComparisonFailure | undefined {
  const [first] = Array.isArray(details.problems) ? details.problems : [];
  const reason = (first as { readonly reason?: unknown } | undefined)?.reason;
  if (isReason(reason)) return OF_REASON[reason];
  // The engine of the models says it without a list of problems.
  if (isReason(details.reason)) return OF_REASON[details.reason];
  if (details.problem === "truncated_input") return "too_much_data";
  if (details.reason === "shape_too_heavy") {
    return details.limit === "time" ? "busy" : "too_much_data";
  }
  return OF_CODE[code];
}
