/** A figure of a model written as its column says, with its unit. */
import { type FormatEnvironment, resolveFormat, tolerantFormatter } from "@mixto/core/format";
import type { DataModelPreviewDto } from "@/lib/data-model-api";
import type { Asked } from "./questions";
import type { Reading } from "./readings";

export type AnswerColumn = DataModelPreviewDto["columns"][number];

/** `null`: there is no figure to say. */
export function figureText(
  environment: FormatEnvironment,
  column: AnswerColumn | undefined,
  value: unknown,
): string | null {
  if (column === undefined || value === null || value === undefined) return null;
  const format = resolveFormat(column);
  const written = format === null ? null : tolerantFormatter(environment).of(format)(value);
  // The format already writes the unit of the column.
  return written?.ok ? written.text : String(value);
}

/** What each measure gives, and those that could not be calculated: one that gives nothing is not. */
export function figuresSaid(
  environment: FormatEnvironment,
  asked: readonly Asked[],
  answers: readonly (Reading | undefined)[],
): { readonly measures: Map<string, string>; readonly failed: Set<string> } {
  const measures = new Map<string, string>();
  const failed = new Set<string>();
  asked.forEach(({ question }, at) => {
    const reading = answers[at];
    if (reading?.kind === "failed") for (const name of question.measures) failed.add(name);
    if (reading?.kind !== "ready") return;
    const { columns, rows } = reading.answer;
    columns.forEach((column, position) => {
      const text = figureText(environment, column, rows[0]?.[position]);
      // Of several currencies there are several columns with the name: they are said together.
      const said = measures.get(column.name);
      if (text !== null) measures.set(column.name, said === undefined ? text : `${said} · ${text}`);
    });
    const given = new Set(columns.map((column) => column.name));
    for (const name of question.measures) if (!given.has(name)) failed.add(name);
  });
  return { measures, failed };
}

/** A number of the answer; what is not one, zero. */
export const numberIn = (value: unknown): number => {
  const read = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(read) ? read : 0;
};
