import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { readHeatmap } from "./model";

const result = (rows: unknown[][]): WidgetResult => ({
  columns: [
    { name: "dia", type: "text", role: "dimension" },
    { name: "hora", type: "integer", role: "dimension" },
    { name: "tickets", type: "integer", role: "measure" },
  ],
  rows,
  slots: { x: ["dia"], y: ["hora"], value: ["tickets"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

describe("lo que dibuja el mapa de calor", () => {
  it("una celda por fila en el cruce de su columna y su fila, en el orden en que aparecen", () => {
    const model = readHeatmap(
      result([
        ["Lunes", 10, 12],
        ["Lunes", 11, "30"],
        ["Martes", 10, 8],
        ["Martes", 11, 20],
      ]),
      "min",
      31,
      24,
    );
    expect(model.xs).toEqual(["Lunes", "Martes"]);
    expect(model.ys).toEqual([10, 11]);
    expect(model.cells).toEqual([
      { x: 0, y: 0, value: 12, row: 0 },
      { x: 0, y: 1, value: 30, row: 1 },
      { x: 1, y: 0, value: 8, row: 2 },
      { x: 1, y: 1, value: 20, row: 3 },
    ]);
    expect([model.min, model.max]).toEqual([8, 30]);
  });

  it("la escala puede empezar en cero, y con todo negativo cero queda arriba", () => {
    const rows = [
      ["Lunes", 10, 12],
      ["Martes", 10, 30],
    ];
    expect(readHeatmap(result(rows), "zero", 31, 24)).toMatchObject({ min: 0, max: 30 });
    const below = readHeatmap(
      result([
        ["Lunes", 10, -5],
        ["Martes", 10, -2],
      ]),
      "zero",
      31,
      24,
    );
    expect([below.min, below.max]).toEqual([-5, 0]);
    const mixed = readHeatmap(
      result([
        ["Lunes", 10, -5],
        ["Martes", 10, 7],
      ]),
      "min",
      31,
      24,
    );
    expect([mixed.min, mixed.max]).toEqual([-5, 7]);
  });

  it("una fila sin valor deja su celda vacía pero su columna y su fila existen, y se cuenta", () => {
    const model = readHeatmap(
      result([
        ["Lunes", 10, null],
        ["Martes", 11, "abc"],
      ]),
      "min",
      31,
      24,
    );
    expect(model.cells).toEqual([]);
    expect(model.xs).toEqual(["Lunes", "Martes"]);
    expect(model.ys).toEqual([10, 11]);
    expect(model.skipped).toBe(2);
    expect([model.min, model.max]).toEqual([null, null]);
  });

  it("un cruce que llega dos veces vale el primero, y el segundo se cuenta", () => {
    const model = readHeatmap(
      result([
        ["Lunes", 10, 5],
        ["Lunes", 10, 99],
      ]),
      "min",
      31,
      24,
    );
    // The cell belongs to the first row: it is chosen with it (ADR 0205).
    expect(model.cells).toEqual([{ x: 0, y: 0, value: 5, row: 0 }]);
    expect(model.repeated).toBe(1);
    expect(model.max).toBe(5);
  });

  it("pasado el tope, las columnas y filas que siguen no se dibujan y se cuentan", () => {
    const rows = ["A", "B", "C", "D"].flatMap((dia) => [1, 2, 3].map((hora) => [dia, hora, 1]));
    const model = readHeatmap(result(rows), "min", 2, 2);
    expect(model.xs).toEqual(["A", "B"]);
    expect(model.ys).toEqual([1, 2]);
    expect(model.cells).toHaveLength(4);
    expect(model.hiddenColumns).toBe(2);
    expect(model.hiddenRows).toBe(1);
  });

  it("una fila que solo cruza columnas ocultas no toma lugar, ni una columna de filas ocultas", () => {
    // «2» only crosses «C», which passes the column cap: it does not leave an empty row.
    const rows = readHeatmap(
      result([
        ["A", 1, 5],
        ["B", 1, 6],
        ["C", 2, 7],
        ["A", 3, 8],
      ]),
      "min",
      2,
      2,
    );
    expect(rows.xs).toEqual(["A", "B"]);
    expect(rows.ys).toEqual([1, 3]);
    expect(rows.cells).toHaveLength(3);
    expect([rows.hiddenColumns, rows.hiddenRows]).toEqual([1, 0]);
    // «B» only crosses «5», which passes the row cap: it does not leave an empty column.
    const columns = readHeatmap(
      result([
        ["A", 1, 5],
        ["A", 3, 6],
        ["B", 5, 7],
      ]),
      "min",
      2,
      2,
    );
    expect(columns.xs).toEqual(["A"]);
    expect(columns.ys).toEqual([1, 3]);
    expect([columns.hiddenColumns, columns.hiddenRows]).toEqual([0, 1]);
  });

  it("1 y «1» son filas distintas", () => {
    const model = readHeatmap(
      result([
        ["Lunes", 1, 5],
        ["Lunes", "1", 6],
      ]),
      "min",
      31,
      24,
    );
    expect(model.ys).toEqual([1, "1"]);
    expect(model.repeated).toBe(0);
  });
});
