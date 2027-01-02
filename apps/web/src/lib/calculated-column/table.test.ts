import { type DatasetColumn, type DatasetColumnType, plainColumn } from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import { cellsOf, type TableRows } from "@/lib/dataset-table/table-rows";
import { createCalculator, queriedRows } from "./table";

const calculated = (
  name: string,
  text: string,
  type: DatasetColumnType = "decimal",
): DatasetColumn => {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
  if (!parsed.ok) throw new Error(parsed.problem.reason);
  return { ...plainColumn(name, type), formula: parsed.formula };
};
const SETTINGS = { timezone: "America/Santiago", weekStart: 1 as const, today: "2026-05-04" };
const QUERIED = [
  plainColumn("dia", "date"),
  plainColumn("lluvia", "decimal"),
  plainColumn("riego", "decimal"),
];
const READ: TableRows = {
  columns: QUERIED.map(({ name, type }) => ({ name, type })),
  rows: [
    ["2026-05-01", "4.50", "2"],
    ["2026-05-02", null, "1"],
    ["2026-05-03", "1", "0"],
  ],
  truncated: false,
};
const valuesOf = (table: TableRows, name: string) => {
  const at = table.columns.findIndex((one) => one.name === name);
  const cells = cellsOf(table, at);
  return table.rows.map((_, row) => cells(row));
};

describe("las filas leídas con sus columnas calculadas", () => {
  it("las pone al final, en su orden, y una puede salir de otra que va después", () => {
    const columns = [
      ...QUERIED,
      calculated("doble", "[agua] * 2"),
      calculated("agua", "[lluvia] + [riego]"),
    ];
    const table = createCalculator()(READ, columns, SETTINGS);
    expect(table.columns.map(({ name }) => name)).toEqual([
      "dia",
      "lluvia",
      "riego",
      "doble",
      "agua",
    ]);
    expect(valuesOf(table, "agua").map((one) => (one === null ? null : Number(one)))).toEqual([
      6.5,
      null,
      1,
    ]);
    expect(valuesOf(table, "doble").map((one) => (one === null ? null : Number(one)))).toEqual([
      13,
      null,
      2,
    ]);
    // The rows that were read are the same ones: nothing is written into them.
    expect(table.rows).toBe(READ.rows);
  });

  it("no vuelve a calcular la que no cambió: ni con otro nombre ni al cambiar otra", () => {
    const calculate = createCalculator();
    const agua = calculated("agua", "[lluvia] + [riego]");
    const first = calculate(READ, [...QUERIED, agua, calculated("x", "[riego] * 2")], SETTINGS);
    const second = calculate(
      READ,
      [...QUERIED, { ...agua, name: "mojado" }, calculated("x", "[riego] * 3")],
      SETTINGS,
    );
    expect(second.own?.[0]).toBe(first.own?.[0]);
    expect(second.own?.[1]).not.toBe(first.own?.[1]);
    expect(
      calculate(
        READ,
        [...QUERIED, { ...agua, name: "mojado" }, calculated("x", "[riego] * 3")],
        SETTINGS,
      ),
    ).toBe(second);
    // Another zone may be another day.
    const elsewhere = calculate(
      READ,
      [...QUERIED, { ...agua, name: "mojado" }, calculated("x", "[riego] * 3")],
      { ...SETTINGS, timezone: "Asia/Tokyo" },
    );
    expect(elsewhere.own?.[0]).not.toBe(second.own?.[0]);
  });

  it("si falta lo que usa, es una vuelta o cambió de tipo, queda sin valores y lo dice", () => {
    const columns = [
      ...QUERIED,
      calculated("a", "[sol] * 2"),
      calculated("b", "[c] + 1"),
      calculated("c", "[b] + 1"),
      calculated("d", "[dia] * 2"),
      calculated("e", "[riego] * 2"),
    ];
    const table = createCalculator()(READ, columns, SETTINGS);
    expect(table.columns.slice(3).map(({ name, unmade }) => [name, unmade])).toEqual([
      ["a", true],
      ["b", true],
      ["c", true],
      ["d", true],
      ["e", undefined],
    ]);
    expect(valuesOf(table, "a")).toEqual([null, null, null]);
  });

  it("la que sale de una cerrada llega cerrada, también a través de otra", () => {
    const columns = READ.columns.map((one) =>
      one.name === "lluvia" ? { ...one, masked: true as const } : one,
    );
    const table = createCalculator()(
      { ...READ, columns },
      [
        ...QUERIED,
        calculated("agua", "[lluvia] + [riego]"),
        calculated("doble", "[agua] * 2"),
        calculated("otra", "[riego] * 2"),
      ],
      SETTINGS,
    );
    expect(table.columns.slice(3).map(({ masked }) => masked)).toEqual([true, true, undefined]);
  });

  it("lo que ya venía calculado de la fuente se deja fuera, y el nombre repetido es de la calculada", () => {
    const read: TableRows = {
      ...READ,
      columns: [...READ.columns, { name: "agua", type: "decimal", calculated: true }],
      rows: READ.rows.map((row) => [...row, "99"]),
    };
    const queried = queriedRows(read, new Set(["riego"]));
    expect(queried.columns.map(({ name }) => name)).toEqual(["dia", "lluvia"]);
    expect(queried.rows[0]).toEqual(["2026-05-01", "4.50"]);
    // One in the middle is taken out of each row by its place.
    expect(queriedRows(READ, new Set(["lluvia"])).rows[0]).toEqual(["2026-05-01", "2"]);
    expect(queriedRows(READ, new Set(["agua"]))).toBe(READ);
  });
});
