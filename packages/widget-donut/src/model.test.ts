import type { WidgetResult } from "@mixto/widgets";
import { paletteFill } from "@mixto/widgets-kit/legend";
import { describe, expect, it } from "vitest";
import { readDonut } from "./model";
import { DEFAULT_OPTIONS } from "./options";

const result = (rows: unknown[][], restRow: number | null = null): WidgetResult => ({
  columns: [
    { name: "canal", type: "text", role: "dimension" },
    { name: "venta", type: "decimal", role: "measure" },
  ],
  rows,
  slots: { category: ["canal"], value: ["venta"] },
  restRow,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

describe("lo que dibuja la dona", () => {
  it("una parte por fila, en su orden, con su parte del total", () => {
    const model = readDonut(
      result([
        ["Tienda", "60"],
        ["Web", 30],
        ["Mayorista", "10.0"],
      ]),
      8,
    );
    expect(model.slices.map((s) => [s.name, s.value, s.share, s.rest])).toEqual([
      ["Tienda", 60, 0.6, false],
      ["Web", 30, 0.3, false],
      ["Mayorista", 10, 0.1, false],
    ]);
    expect(model.total).toBe(100);
    expect(model.skipped).toBe(0);
    expect(model.categoryColumn?.name).toBe("canal");
    expect(model.valueColumn?.name).toBe("venta");
  });

  it("lo que no es mayor que cero no se dibuja ni entra al total, y se cuenta", () => {
    const model = readDonut(
      result([
        ["A", "80"],
        ["B", "-50"],
        ["C", 0],
        ["D", null],
        ["E", "20"],
        ["F", "abc"],
      ]),
      8,
    );
    expect(model.slices.map((s) => s.name)).toEqual(["A", "E"]);
    expect(model.total).toBe(100);
    expect(model.skipped).toBe(4);
  });

  it("lo que pasa del tope se junta en una sola parte, y nunca se dibujan más que el tope", () => {
    const rows = Array.from({ length: 10 }, (_, i) => [`Canal ${i + 1}`, 10]);
    const model = readDonut(result(rows), 4);
    expect(model.slices).toHaveLength(4);
    expect(model.slices.map((s) => s.name)).toEqual(["Canal 1", "Canal 2", "Canal 3", null]);
    expect(model.slices[3]).toMatchObject({ rest: true, value: 70, row: null, share: 0.7 });
    expect(model.total).toBe(100);
  });

  it("el resto del motor de forma va al final y se junta con lo que pasó del tope", () => {
    const rows = [
      ["A", 40],
      [null, 25],
      ["B", 20],
      ["C", 10],
      ["D", 5],
    ];
    const whole = readDonut(result(rows, 1), 8);
    // «Otros» has no row (ADR 0193, point 12), nor when it gathers just one: the engine's «rest» is
    // not a dimension value.
    expect(whole.slices.map((s) => [s.name, s.rest, s.row])).toEqual([
      ["A", false, 0],
      ["B", false, 2],
      ["C", false, 3],
      ["D", false, 4],
      [null, true, null],
    ]);
    // A single row gathered: its value is written as it arrived.
    expect(whole.slices[4]?.raw).toBe(25);
    const capped = readDonut(result(rows, 1), 3);
    expect(capped.slices.map((s) => [s.name, s.value, s.rest, s.row])).toEqual([
      ["A", 40, false, 0],
      ["B", 20, false, 2],
      [null, 40, true, null],
    ]);
  });

  it("una fila sin dimensión que no es el resto es una parte propia", () => {
    const model = readDonut(
      result([
        [null, 5],
        ["A", 5],
      ]),
      8,
    );
    expect(model.slices.map((s) => [s.name, s.rest])).toEqual([
      [null, false],
      ["A", false],
    ]);
  });

  it("una sola parte conserva su valor como llegó, para escribirlo sin perder cifras", () => {
    const model = readDonut(result([["Única", "9007199254740993"]]), 8);
    expect(model.rawTotal).toBe("9007199254740993");
    expect(model.slices[0]?.share).toBe(1);
  });

  it("sin filas que se puedan dibujar no hay partes", () => {
    const model = readDonut(
      result([
        ["A", 0],
        ["B", null],
      ]),
      8,
    );
    expect(model.slices).toEqual([]);
    expect(model.total).toBe(0);
    expect(model.skipped).toBe(2);
    expect(readDonut(result([]), 8).slices).toEqual([]);
  });
});

describe("los colores de la dona con las opciones de fábrica (ADR 0193)", () => {
  it("con más partes que colores, ninguna parte repite color, tampoco vecinas en el anillo", () => {
    for (const count of [5, 6, 7, 8, 13, 30]) {
      const rows = Array.from({ length: count }, (_, i) => [`Parte ${i + 1}`, 100 - i]);
      const slices = readDonut(result(rows), DEFAULT_OPTIONS.maxSlices).slices;
      const colors = slices.map((_, i) => paletteFill(i));
      expect(new Set(colors).size).toBe(colors.length);
      // The last and the first touch: the ring goes all the way round.
      expect(colors.at(-1) === colors[0] && colors.length > 1).toBe(false);
    }
  });
});
