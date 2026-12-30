import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { readPercentBars } from "./model";

const long = (rows: unknown[][]): WidgetResult => ({
  columns: [
    { name: "tienda", type: "text", role: "dimension" },
    { name: "canal", type: "text", role: "dimension" },
    { name: "venta", type: "decimal", role: "measure" },
  ],
  rows,
  slots: { category: ["tienda"], series: ["canal"], values: ["venta"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

const wide = (rows: unknown[][]): WidgetResult => ({
  columns: [
    { name: "tienda", type: "text", role: "dimension" },
    { name: "contado", type: "decimal", role: "measure" },
    { name: "credito", type: "decimal", role: "measure" },
  ],
  rows,
  slots: { category: ["tienda"], values: ["contado", "credito"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

type Model = ReturnType<typeof readPercentBars>;
/**
 * The share of each segment in its bar, as the layer will draw it: the value over the sum of its bar.
 */
const totalsOf = (model: Model) =>
  model.categories.map((_, i) => model.series.reduce((sum, one) => sum + (one.values[i] ?? 0), 0));
const sharesOf = (model: Model, values: readonly number[]) =>
  values.map((value, i) => {
    const total = totalsOf(model)[i] ?? 0;
    return total > 0 ? value / total : 0;
  });
const shape = (model: Model) =>
  model.series.map((s) => [s.name, s.values, sharesOf(model, s.values)]);

describe("lo que dibujan las barras al 100 %", () => {
  it("con una dimensión de series, cada valor suyo es un tramo y cada barra suma 1", () => {
    const model = readPercentBars(
      long([
        ["Norte", "Web", "30"],
        ["Norte", "Local", 70],
        ["Sur", "Local", 20],
        ["Sur", "Web", 60],
      ]),
      12,
      6,
    );
    expect(model.categories).toEqual([
      { name: "Norte", rest: false },
      { name: "Sur", rest: false },
    ]);
    expect(totalsOf(model)).toEqual([100, 80]);
    expect(shape(model)).toEqual([
      ["Web", [30, 60], [0.3, 0.75]],
      ["Local", [70, 20], [0.7, 0.25]],
    ]);
    expect(model.seriesColumn?.name).toBe("canal");
    expect(model.series.every((s) => !s.fromMeasure)).toBe(true);
  });

  it("sin dimensión de series, cada medida es un tramo con el nombre de su columna", () => {
    const model = readPercentBars(
      wide([
        ["Norte", 25, 75],
        ["Sur", "10", "30"],
      ]),
      12,
      6,
    );
    expect(shape(model)).toEqual([
      ["contado", [25, 10], [0.25, 0.25]],
      ["credito", [75, 30], [0.75, 0.75]],
    ]);
    expect(model.series.every((s) => s.fromMeasure)).toBe(true);
    expect(model.seriesColumn).toBeUndefined();
  });

  it("las filas que repiten categoría y serie se suman, y la combinación que falta vale cero", () => {
    const model = readPercentBars(
      long([
        ["Norte", "Web", 10],
        ["Norte", "Web", 30],
        ["Norte", "Local", 60],
        ["Sur", "Web", 5],
      ]),
      12,
      6,
    );
    expect(shape(model)).toEqual([
      ["Web", [40, 5], [0.4, 1]],
      ["Local", [60, 0], [0.6, 0]],
    ]);
  });

  it("un negativo no compone y se cuenta; una barra sin total queda vacía, no rota", () => {
    const model = readPercentBars(
      wide([
        ["Norte", -20, 50],
        ["Sur", 0, null],
      ]),
      12,
      6,
    );
    expect(model.negatives).toBe(1);
    expect(shape(model)).toEqual([
      ["contado", [0, 0], [0, 0]],
      ["credito", [50, 0], [1, 0]],
    ]);
    expect(totalsOf(model)).toEqual([50, 0]);
  });

  it("lo que pasa del tope de barras y de series se junta, y nunca hay más que el tope", () => {
    const rows = ["A", "B", "C", "D"].flatMap((tienda) =>
      ["Web", "Local", "Teléfono", "Catálogo"].map((canal) => [tienda, canal, 10]),
    );
    const model = readPercentBars(long(rows), 3, 2);
    expect(model.categories.map((c) => [c.name, c.rest])).toEqual([
      ["A", false],
      ["B", false],
      [null, true],
    ]);
    expect(totalsOf(model)).toEqual([40, 40, 80]);
    expect(model.series.map((s) => [s.name, s.rest, s.values, sharesOf(model, s.values)])).toEqual([
      ["Web", false, [10, 10, 20], [0.25, 0.25, 0.25]],
      [null, true, [30, 30, 60], [0.75, 0.75, 0.75]],
    ]);
  });

  it("un tramo dice su fila solo si lo dibuja una sola; uno que suma varias o de «Otros», ninguna", () => {
    const model = readPercentBars(
      long([
        ["Norte", "Web", 10],
        ["Norte", "Web", 30],
        ["Norte", "Local", 60],
        ["Sur", "Web", 5],
        ["Sur", "Local", -2],
        ["Este", "Web", 7],
        ["Oeste", "Web", 1],
      ]),
      3,
      6,
    );
    // Norte·Web adds two rows; Sur·Local is negative and draws nothing; Este and Oeste go into
    // «Otros».
    expect(model.series.map((s) => [s.name, s.rows, s.measure])).toEqual([
      ["Web", [null, 3, null], 0],
      ["Local", [2, null, null], 0],
    ]);
    const capped = readPercentBars(
      long([
        ["Norte", "Web", 10],
        ["Norte", "Local", 5],
      ]),
      12,
      1,
    );
    expect(capped.series.map((s) => [s.rest, s.rows])).toEqual([[true, [null]]]);
  });

  it("sin dimensión de series, los tramos de una categoría son de la misma fila, cada uno con su medida", () => {
    const model = readPercentBars(
      wide([
        ["Norte", 20, 50],
        ["Sur", 0, 10],
      ]),
      12,
      6,
    );
    expect(model.series.map((s) => [s.name, s.rows, s.measure])).toEqual([
      ["contado", [0, null], 0],
      ["credito", [0, 1], 1],
    ]);
  });

  it("sin filas no hay barras ni series", () => {
    const model = readPercentBars(long([]), 12, 6);
    expect(model.categories).toEqual([]);
    expect(model.series).toEqual([]);
  });
});
