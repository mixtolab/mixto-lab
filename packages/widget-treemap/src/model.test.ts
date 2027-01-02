import type { WidgetColumn, WidgetData, WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { readTreemap } from "./model";

/** What the groups add up: the whole of the tree, which the layer calculates on drawing. */
const sumOf = (model: ReturnType<typeof readTreemap>) =>
  model.groups.reduce((sum, group) => sum + group.value, 0);

const flat = (rows: unknown[][], restRow: number | null = null): WidgetResult => ({
  columns: [
    { name: "categoria", type: "text", role: "dimension" },
    { name: "venta", type: "decimal", role: "measure" },
  ],
  rows,
  slots: { category: ["categoria"], value: ["venta"] },
  restRow,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

const nested = (rows: unknown[][]): WidgetResult => ({
  columns: [
    { name: "linea", type: "text", role: "dimension" },
    { name: "categoria", type: "text", role: "dimension" },
    { name: "venta", type: "decimal", role: "measure" },
  ],
  rows,
  slots: { category: ["linea", "categoria"], value: ["venta"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

const alone = (main: WidgetResult): WidgetData => ({ main, extra: {} });

describe("lo que dibuja el árbol de rectángulos", () => {
  it("con un nivel, un rectángulo por fila con su parte del total", () => {
    const model = readTreemap(
      alone(
        flat([
          ["Sillas", "50"],
          ["Mesas", 30],
          ["Lámparas", 20],
        ]),
      ),
      30,
    );
    expect(model.levels).toBe(1);
    expect(model.groups).toHaveLength(1);
    // Its share of the total is calculated by the layer on drawing (ADR 0204), not the model.
    expect(model.groups[0]?.leaves.map((l) => [l.name, l.value])).toEqual([
      ["Sillas", 50],
      ["Mesas", 30],
      ["Lámparas", 20],
    ]);
    expect(sumOf(model)).toBe(100);
    expect(model.groupColumn).toBeUndefined();
    expect(model.itemColumn?.name).toBe("categoria");
  });

  it("con dos niveles, las partes van dentro de su grupo, en el orden en que aparece", () => {
    const model = readTreemap(
      alone(
        nested([
          ["Hogar", "Sillas", 40],
          ["Jardín", "Macetas", 20],
          ["Hogar", "Mesas", 30],
          ["Jardín", "Riego", 10],
        ]),
      ),
      30,
    );
    expect(model.levels).toBe(2);
    expect(model.groupColumn?.name).toBe("linea");
    expect(model.groups.map((g) => [g.name, g.value, g.leaves.map((l) => l.name)])).toEqual([
      ["Hogar", 70, ["Sillas", "Mesas"]],
      ["Jardín", 30, ["Macetas", "Riego"]],
    ]);
  });

  it("lo que no es mayor que cero no tiene área, y lo negativo sí entra al total", () => {
    const model = readTreemap(
      alone(
        flat([
          ["A", 10],
          ["B", -3],
          ["C", 0],
          ["D", null],
        ]),
      ),
      30,
    );
    expect(model.groups[0]?.leaves.map((l) => l.name)).toEqual(["A"]);
    expect(model.skipped).toBe(2);
    expect(sumOf(model)).toBe(10);
    expect(model).toMatchObject({ adds: false, whole: 7, below: { count: 1, value: -3 } });
  });

  it("takes what is below zero off its group and off the whole", () => {
    const model = readTreemap(
      alone(
        nested([
          ["Hogar", "Sillas", 50],
          ["Hogar", "Devoluciones", -20],
          ["Jardín", "Macetas", 30],
          ["Bodega", "Ajustes", -5],
        ]),
      ),
      30,
    );
    expect(model.groups.map((g) => [g.name, g.value, g.told])).toEqual([
      ["Hogar", 50, 30],
      ["Jardín", 30, 30],
    ]);
    expect(model).toMatchObject({ whole: 55, below: { count: 2, value: -25 }, skipped: 0 });
  });

  it("lo que pasa del tope se junta en un rectángulo, y nunca hay más que el tope", () => {
    const rows = Array.from({ length: 9 }, (_, i) => [`Parte ${i + 1}`, 10]);
    const one = readTreemap(alone(flat(rows)), 4);
    const leaves = one.groups.flatMap((g) => g.leaves);
    expect(leaves).toHaveLength(4);
    // «Otros» gathers six rows: it has none to declare.
    expect(leaves[3]).toMatchObject({ rest: true, value: 60, row: null });
    expect(sumOf(one)).toBe(90);

    const two = readTreemap(
      alone(
        nested([
          ["Hogar", "Sillas", 40],
          ["Hogar", "Mesas", 30],
          ["Jardín", "Macetas", 20],
          ["Jardín", "Riego", 10],
        ]),
      ),
      3,
    );
    expect(two.groups.map((g) => [g.name, g.rest, g.value, g.leaves.length])).toEqual([
      ["Hogar", false, 70, 2],
      [null, true, 30, 1],
    ]);
    expect(two.groups.flatMap((g) => g.leaves)).toHaveLength(3);
  });

  it("el resto del motor de forma se junta con lo que pasó del tope", () => {
    const model = readTreemap(
      alone(
        flat(
          [
            ["A", 50],
            [null, 30],
            ["B", 15],
            ["C", 5],
          ],
          1,
        ),
      ),
      2,
    );
    const leaves = model.groups.flatMap((g) => g.leaves);
    expect(leaves.map((l) => [l.name, l.value, l.rest, l.row])).toEqual([
      ["A", 50, false, 0],
      [null, 50, true, null],
    ]);
  });

  it("sin filas que se puedan dibujar no hay grupos", () => {
    expect(readTreemap(alone(flat([["A", 0]])), 30).groups).toEqual([]);
    expect(readTreemap(alone(flat([])), 30).groups).toEqual([]);
  });
});

/** The same rows, with a measure that is not added up and what the source says of each whole. */
const told = (
  main: WidgetResult,
  whole: unknown,
  groups: readonly (readonly unknown[])[] = [],
  measure: Partial<WidgetColumn> = { agg: "avg" },
): WidgetData => {
  const columns = main.columns.map((column) =>
    column.role === "measure" ? { ...column, ...measure } : column,
  );
  const [first, last] = [columns[0], columns.at(-1)];
  const slots = { value: ["venta"] };
  const rest = { restRow: null, truncated: false };
  return {
    main: { ...main, columns },
    extra: {},
    wholes: {
      whole:
        whole === null
          ? null
          : { ...rest, columns: last ? [last] : [], rows: [[whole]], slots, rowsBeforeLimit: 1 },
      groups: {
        ...rest,
        columns: first && last ? [first, last] : [],
        rows: groups,
        slots: { ...slots, category: [first?.name ?? ""] },
        rowsBeforeLimit: groups.length,
      },
    },
  };
};

describe("when the parts do not add up to the whole (ADR 0403)", () => {
  it("no rectangle is a share, and each group says what the source says of it", () => {
    const main = nested([
      ["Hogar", "Sillas", 40],
      ["Hogar", "Mesas", 30],
      ["Jardín", "Macetas", 20],
    ]);
    const model = readTreemap(
      told(main, 31, [
        ["Jardín", 20],
        ["Hogar", "33.5"],
      ]),
      30,
    );
    expect(model.adds).toBe(false);
    // Its area is that of its parts, and what it says is not.
    expect(model.groups.map((group) => [group.name, group.value, group.told])).toEqual([
      ["Hogar", 70, "33.5"],
      ["Jardín", 20, 20],
    ]);
    // A group the source did not bring has no figure to say.
    const missing = readTreemap(told(main, 31, [["Hogar", 33]]), 30);
    expect(missing.groups.map((group) => group.told)).toEqual([33, null]);
  });

  it("does not put together what goes past the cap: it is counted", () => {
    const rows = Array.from({ length: 9 }, (_, i) => [`Parte ${i + 1}`, 10 + i]);
    const model = readTreemap(told(flat(rows), 14), 4);
    expect(model.groups.flatMap((group) => group.leaves.map((leaf) => leaf.rest))).toEqual([
      false,
      false,
      false,
    ]);
    expect(model.over).toBe(6);
  });

  it("draws what the engine gathered, which brings its own figure", () => {
    const model = readTreemap(
      told(
        flat(
          [
            ["A", 50],
            [null, 30],
          ],
          1,
        ),
        41,
      ),
      30,
    );
    expect(model.groups[0]?.leaves.map((leaf) => [leaf.value, leaf.rest])).toEqual([
      [50, false],
      [30, true],
    ]);
    expect(model.over).toBe(0);
  });

  it("a distinct count that matches its whole is added up as always", () => {
    const main = nested([
      ["Hogar", "Sillas", 4],
      ["Hogar", "Mesas", 3],
    ]);
    const model = readTreemap(told(main, 7, [["Hogar", 7]], { agg: "count_distinct" }), 30);
    expect(model.adds).toBe(true);
    expect(model.groups[0]).not.toHaveProperty("told");
  });
});
