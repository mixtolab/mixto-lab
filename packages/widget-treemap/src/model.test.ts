import type { WidgetResult } from "@mixto/widgets";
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

describe("lo que dibuja el árbol de rectángulos", () => {
  it("con un nivel, un rectángulo por fila con su parte del total", () => {
    const model = readTreemap(
      flat([
        ["Sillas", "50"],
        ["Mesas", 30],
        ["Lámparas", 20],
      ]),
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
      nested([
        ["Hogar", "Sillas", 40],
        ["Jardín", "Macetas", 20],
        ["Hogar", "Mesas", 30],
        ["Jardín", "Riego", 10],
      ]),
      30,
    );
    expect(model.levels).toBe(2);
    expect(model.groupColumn?.name).toBe("linea");
    expect(model.groups.map((g) => [g.name, g.value, g.leaves.map((l) => l.name)])).toEqual([
      ["Hogar", 70, ["Sillas", "Mesas"]],
      ["Jardín", 30, ["Macetas", "Riego"]],
    ]);
  });

  it("lo que no es mayor que cero no tiene área y se cuenta", () => {
    const model = readTreemap(
      flat([
        ["A", 10],
        ["B", -3],
        ["C", 0],
        ["D", null],
      ]),
      30,
    );
    expect(model.groups[0]?.leaves.map((l) => l.name)).toEqual(["A"]);
    expect(model.skipped).toBe(3);
    expect(sumOf(model)).toBe(10);
  });

  it("lo que pasa del tope se junta en un rectángulo, y nunca hay más que el tope", () => {
    const rows = Array.from({ length: 9 }, (_, i) => [`Parte ${i + 1}`, 10]);
    const one = readTreemap(flat(rows), 4);
    const leaves = one.groups.flatMap((g) => g.leaves);
    expect(leaves).toHaveLength(4);
    // «Otros» gathers six rows: it has none to declare.
    expect(leaves[3]).toMatchObject({ rest: true, value: 60, row: null });
    expect(sumOf(one)).toBe(90);

    const two = readTreemap(
      nested([
        ["Hogar", "Sillas", 40],
        ["Hogar", "Mesas", 30],
        ["Jardín", "Macetas", 20],
        ["Jardín", "Riego", 10],
      ]),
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
      flat(
        [
          ["A", 50],
          [null, 30],
          ["B", 15],
          ["C", 5],
        ],
        1,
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
    expect(readTreemap(flat([["A", 0]]), 30).groups).toEqual([]);
    expect(readTreemap(flat([]), 30).groups).toEqual([]);
  });
});
