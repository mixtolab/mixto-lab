import { expect, it } from "vitest";
import { type About, aboutCell, aboutColumn } from "./about";
import type { CellContext, TableColumn } from "./cell";
import { type Facts, factsOf, figureAt } from "./facts";
import { FACTS } from "./options";

const euro = (value: unknown) => `${value} €`;
/** A measure with what it was before in the second place of each row. */
const column = (given: Partial<TableColumn> = {}) =>
  ({
    id: "sales",
    at: 0,
    label: "Sales",
    figure: true,
    column: { name: "sales", type: "decimal", role: "measure" },
    own: { display: "auto", goodWhen: "up", rules: [] },
    said: null,
    change: null,
    moved: {
      unit: "percent",
      written: (value: unknown, before: unknown) => ({
        change: Number(value) - Number(before),
        text: `${Math.round((Number(value) / Number(before) - 1) * 100)}%`,
      }),
      by: (value: unknown, before: unknown) => String(Number(value) - Number(before)),
    },
    previous: (index: number) => [40, 60, null][index],
    write: euro,
    ...given,
  }) as unknown as TableColumn;

const ROWS = [[50], [30], [20]];
const about = (rows: readonly (readonly unknown[])[], given: Partial<About> = {}): About => {
  const known = new Map<TableColumn, Facts>();
  return {
    told: FACTS.map((says) => ({ says, name: "" })),
    named: ({ says, name }) => name || says,
    ranked: (rank, total) => `${rank} of ${total}`,
    context: {
      pending: false,
      progress: (part: number) => ({ text: `${part * 100}%` }),
      count: String,
    } as unknown as CellContext,
    facts: (col) => {
      const found = known.get(col) ?? factsOf(rows, (row, at) => figureAt(col, row, at));
      known.set(col, found);
      return found;
    },
    truncated: false,
    totalOf: () => 100,
    ...given,
  };
};
const said = (content: ReturnType<typeof aboutCell> | null) =>
  content &&
  [...content.lines, ...(content.among ?? [])].map(({ name, text }) => `${name}: ${text}`);

it("says what a figure was, how much it changed and its place among the others", () => {
  expect(said(aboutCell("North", column(), [50], 0, about(ROWS)))).toEqual([
    "Sales: 50 €",
    "before: 40 €",
    "change: 10 · 25%",
    "rank: 1 of 3",
    "median: 30 €",
    "share: 50%",
  ]);
  // What is not known is left out: the third one has nothing before.
  expect(said(aboutCell("South", column(), [20], 2, about(ROWS)))).toEqual([
    "Sales: 20 €",
    "rank: 3 of 3",
    "median: 30 €",
    "share: 20%",
  ]);
});

it("says only what whoever builds the page chose, in its order and with its names", () => {
  const told = [
    { says: "median", name: "The usual" },
    { says: "before", name: "" },
  ] as const;
  const content = aboutCell("North", column(), [50], 0, about(ROWS, { told }));
  expect(said(content)).toEqual(["Sales: 50 €", "The usual: 30 €", "before: 40 €"]);
});

it("says nothing against the others when it is alone or some did not arrive", () => {
  const alone = ["Sales: 50 €", "before: 40 €", "change: 10 · 25%"];
  expect(said(aboutCell("North", column(), [50], 0, about([[50]])))).toEqual(alone);
  expect(said(aboutCell("North", column(), [50], 0, about(ROWS, { truncated: true })))).toEqual(
    alone,
  );
  expect(aboutColumn(column(), about(ROWS, { truncated: true }))).toBeNull();
});

it("says between what and what a column is, and how many rows say nothing", () => {
  expect(said(aboutColumn(column(), about([...ROWS, [null]])))).toEqual([
    "median: 30 €",
    "high: 50 €",
    "low: 20 €",
    "missing: 1",
  ]);
});
