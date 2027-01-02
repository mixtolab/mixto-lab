import { type DatasetColumn, plainColumn } from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import type { TableRows } from "@/lib/dataset-table/table-rows";
import { type ColumnFacts, lookForFacts } from "./facts";
import { createCalculator } from "./table";

const SETTINGS = { timezone: "Etc/UTC", weekStart: 1 as const, today: "2026-05-04" };
const QUERIED = [
  plainColumn("lluvia", "decimal"),
  plainColumn("plantas", "integer"),
  plainColumn("huerto", "text"),
];
const READ: TableRows = {
  columns: QUERIED.map(({ name, type }) => ({ name, type })),
  rows: [
    ["4", 2, "Norte"],
    ["-3", 1, "Sur"],
    ["5", 0, "Sur"],
    ["6", 0, null],
    [null, 3, "Norte"],
  ],
  truncated: false,
};

/** What is said of a formula, and how many times it gave the screen its turn. */
function factsOf(text: string, read = READ): { facts: ColumnFacts; turns: number } {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
  if (!parsed.ok) throw new Error(parsed.problem.reason);
  const own: DatasetColumn = { ...plainColumn("x", "decimal"), formula: parsed.formula };
  const table = createCalculator()(read, [...QUERIED, own], SETTINGS);
  const work = lookForFacts(table, QUERIED.length, parsed.formula, SETTINGS);
  for (let turns = 0; ; turns += 1) {
    const step = work.next();
    if (step.done === true) return { facts: step.value, turns };
  }
}

describe("lo que se dice de una columna calculada", () => {
  it("cuántas quedaron vacías, cuáles, y por qué la mayoría", () => {
    const { facts } = factsOf("[lluvia] / [plantas]");
    expect({ ...facts, empty: [...facts.empty] }).toEqual({
      rows: 5,
      empty: [2, 3, 4],
      below: 1,
      why: { reason: { is: "zero", name: "plantas" }, all: false },
    });
  });

  it("si la razón es una sola, lo dice; y entre vacías de una columna, cuál", () => {
    expect(factsOf("[lluvia] * 2").facts.why).toEqual({
      reason: { is: "column", name: "lluvia" },
      all: true,
    });
    // The same column in two places is one reason.
    expect(factsOf("[lluvia] + [lluvia]").facts.why?.all).toBe(true);
    expect(factsOf("[plantas] * 2").facts).toMatchObject({ below: 0, why: null });
  });

  it("sigue el camino que tomó cada fila por las condiciones", () => {
    expect(factsOf('IF([huerto] = "Norte", [lluvia], 1)').facts.why?.reason).toEqual({
      is: "column",
      name: "lluvia",
    });
    expect(factsOf('CASE([huerto] = "Norte", 1)').facts.why).toEqual({
      reason: { is: "unmatched" },
      all: false,
    });
    expect(factsOf("IFEMPTY([lluvia], [lluvia] / 0)").facts.why?.reason).toEqual({
      is: "column",
      name: "lluvia",
    });
    expect(factsOf("[lluvia] / ([plantas] * 0)").facts.why?.reason).toEqual({
      is: "zero",
      name: null,
    });
  });

  it("deja la pantalla libre cada tanto, sin saltarse ninguna fila", () => {
    const rows = Array.from({ length: 1000 }, (_, at) => [at % 2 === 0 ? null : "-1", 1, "a"]);
    const { facts, turns } = factsOf("[lluvia] * 2", { ...READ, rows });
    expect(turns).toBe(3);
    expect([facts.empty.length, facts.below]).toEqual([500, 500]);
  });
});
