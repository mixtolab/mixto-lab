/**
 * Si el dataset de un calendario sirve: lo preguntan guardar la regla y publicar una página que la
 * nombra (ADR 0162). Es pura: recibe lo que se sabe del dataset.
 */
import type { CalendarAlignmentRule, DatasetDefinition } from "@mixto/core";

export type CalendarProblemKind =
  /** El dataset no existe en el espacio. */
  | "calendar_not_found"
  | "calendar_not_published"
  /** Su versión publicada no guardó columnas. */
  | "calendar_not_measured"
  /** `column` no está, está dos veces o no es una fecha. `problem` dice cuál. */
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
