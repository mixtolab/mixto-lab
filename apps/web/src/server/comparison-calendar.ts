/**
 * Whether the dataset of a calendar serves: saving the rule and publishing a page that names it ask
 * this (ADR 0162). It is pure: it receives what is known of the dataset.
 */
import type { CalendarAlignmentRule, DatasetDefinition } from "@mixto/core";

export type CalendarProblemKind =
  /** The dataset does not exist in the workspace. */
  | "calendar_not_found"
  | "calendar_not_published"
  /** Its published version saved no columns. */
  | "calendar_not_measured"
  /** `column` is not there, is there twice or is not a date. `problem` says which. */
  | "calendar_column";

export interface CalendarProblem {
  readonly reason: CalendarProblemKind;
  readonly params: Readonly<Record<string, string>>;
}

export function calendarDatasetProblems(
  alignment: CalendarAlignmentRule,
  dataset: { readonly published: DatasetDefinition | null } | undefined,
): CalendarProblem[] {
  if (dataset === undefined) return [{ reason: "calendar_not_found", params: {} }];
  if (dataset.published === null) return [{ reason: "calendar_not_published", params: {} }];
  const columns = dataset.published.columns;
  if (columns.length === 0) return [{ reason: "calendar_not_measured", params: {} }];
  const problems: CalendarProblem[] = [];
  for (const column of [alignment.dateColumn, alignment.compareColumn]) {
    const [found, repeated] = columns.filter((c) => c.name === column);
    const problem =
      found === undefined
        ? "unknown"
        : repeated !== undefined
          ? "ambiguous"
          : found.type !== "date"
            ? "wrong_type"
            : null;
    if (problem !== null) {
      problems.push({ reason: "calendar_column", params: { column, problem } });
    }
  }
  return problems;
}
