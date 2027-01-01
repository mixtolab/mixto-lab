/**
 * What a measure can start from (ADR 0390): the usual ways to calculate, already written with data of
 * the model that can be calculated like that. Each piece of data in them is an example, to be changed
 * by touching another.
 */

import type { ColumnProfile } from "@/lib/column-profile/profile";
import type { Stretch } from "@/lib/formula-editor/assist";
import type { FormulaWords } from "@/lib/formula-editor/words";
import { isNumeric, usualCalculation } from "./column-use";
import type { EditorModel } from "./model";
import { isJoin, type Loose, proposals } from "./own-columns";

export const STARTERS = ["average", "ratio", "distinct", "matching"] as const;
export type StarterKind = (typeof STARTERS)[number];

export interface Starter {
  readonly kind: StarterKind;
  readonly text: string;
  readonly examples: readonly Stretch[];
}

/** A text by its parts: what goes in a list is an example. */
type Part = string | readonly [example: string];
function put(kind: StarterKind, parts: readonly Part[]): Starter {
  let text = "";
  const examples: Stretch[] = [];
  for (const part of parts) {
    const written = typeof part === "string" ? part : part[0];
    if (typeof part !== "string") examples.push([text.length, text.length + written.length]);
    text += written;
  }
  return { kind, text, examples };
}

/** How many pieces of data are tried before leaving one out: of the first ones, some always goes. */
const TRIED = 6;

/** Those that can be calculated with what the model has; `valid` says which. */
export function startersFor(
  model: EditorModel,
  words: FormulaWords,
  {
    valid,
    profileOf,
  }: {
    readonly valid: (text: string) => boolean;
    readonly profileOf: (datasetId: string, column: string) => ColumnProfile | null;
  },
): readonly Starter[] {
  const write = ({ table, column }: Loose): string | null =>
    column === null ? null : (words.column(table.name, column.name)?.insert ?? null);
  const none = new Set<string>();
  const added = proposals(model, "measure", none).filter((one) => one.column !== null);
  const numbers =
    added.length > 0
      ? added
      : (model.tables ?? []).flatMap((table) =>
          (table.columns ?? [])
            .filter((column) => isNumeric(column) && column.hidden !== true)
            .map((column) => ({ table, column }))
            .filter((one) => !isJoin(model, one)),
        );
  const separate = proposals(model, "dimension", none);
  const names = separate.filter((one) => one.column?.type === "text");
  /** One that repeats says what is counted: of a name for each row there is nothing to count. */
  const repeated = (one: Loose) => {
    const top = profileOf(one.table.datasetId, one.column?.name ?? "")?.top?.[0];
    return top !== undefined && top.count > 1 && typeof top.value === "string" ? top.value : null;
  };

  const first = (
    of: readonly Loose[],
    make: (written: string, one: Loose) => Starter | null,
  ): readonly Starter[] => {
    for (const one of of.slice(0, TRIED)) {
      const written = write(one);
      const starter = written === null ? null : make(written, one);
      if (starter !== null && valid(starter.text)) return [starter];
    }
    return [];
  };
  const rowsOf = (table: string) => words.rows(table)?.as?.table ?? null;

  /**
   * Those that are usually calculated like that go first: adding temperatures up says nothing. And of
   * them, those of a table with a date: what they give can be followed in time.
   */
  const usually = (wanted: "sum" | "avg") => {
    const rank = ({ table, column }: Loose) =>
      (column !== null && usualCalculation(column) === wanted ? 0 : 2) + (table.date ? 0 : 1);
    return [...numbers].sort((a, b) => rank(a) - rank(b));
  };

  const average = first(usually("avg"), (one) => put("average", ["AVERAGE(", [one], ")"]));
  const ratio = first(usually("sum"), (one, { table }) => {
    // So much for each: for each thing its rows are of, which is what joins them with another table.
    // What is of the same table can be separated by the same as the number, and followed in time.
    const here = (table.columns ?? []).map((column) => ({ table, column }));
    const over = [
      ...[
        ...here.filter((other) => isJoin(model, other)),
        ...names.filter((other) => other.table === table),
      ].map((other) => ({ text: write(other), of: "COUNTUNIQUE(" })),
      { text: rowsOf(table.name), of: "COUNTROWS(" },
    ];
    for (const { text, of } of over) {
      if (text === null) continue;
      const starter = put("ratio", ["SUM(", [one], ") / ", of, [text], ")"]);
      if (valid(starter.text)) return starter;
    }
    return null;
  });
  const distinct = first(names, (one) => put("distinct", ["COUNTUNIQUE(", [one], ")"]));
  const known = [...names].sort((a, b) => Number(!repeated(a)) - Number(!repeated(b)));
  const matching = [
    ...first(known, (one, loose) => {
      const value = repeated(loose);
      const rows = rowsOf(loose.table.name);
      if (value === null || rows === null) return null;
      const text = `"${value.replaceAll('"', '""')}"`;
      return put("matching", [`COUNTROWS(${rows}, `, [one], ` = ${text})`]);
    }),
    ...first(numbers, (one, { table }) => {
      const rows = rowsOf(table.name);
      return rows === null ? null : put("matching", [`COUNTROWS(${rows}, `, [one], " > 0)"]);
    }),
  ].slice(0, 1);
  return [...average, ...ratio, ...distinct, ...matching];
}
