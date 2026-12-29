import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import {
  capParts,
  cell,
  intOf,
  numberOf,
  partKey,
  positive,
  slotColumn,
  slotSize,
  textOf,
  written,
} from "./parts";

const result: WidgetResult = {
  columns: [
    { name: "canal", type: "text", role: "dimension" },
    { name: "venta", type: "decimal", role: "measure" },
  ],
  rows: [["Tienda", "120.5"]],
  slots: { category: ["canal"], value: ["venta"] },
  restRow: null,
  rowsBeforeLimit: 1,
  truncated: false,
};

describe("las partes de un gráfico", () => {
  it("ubica la columna de una ranura y dice cuando la ranura no está", () => {
    const value = slotColumn(result, "value");
    expect(value.index).toBe(1);
    expect(value.column?.name).toBe("venta");
    expect(cell(result.rows[0] ?? [], value)).toBe("120.5");
    const missing = slotColumn(result, "series");
    expect(missing).toEqual({ index: -1, column: undefined });
    expect(cell(result.rows[0] ?? [], missing)).toBeUndefined();
    expect(slotSize(result, "category")).toBe(1);
    expect(slotSize(result, "series")).toBe(0);
  });

  it("solo lo mayor que cero tiene tamaño", () => {
    expect(positive("120.5")).toBe(120.5);
    expect(positive(3)).toBe(3);
    for (const value of [0, "0", -4, "-0.5", null, undefined, "", "abc", Number.NaN, "Infinity"]) {
      expect(positive(value), String(value)).toBeNull();
    }
  });

  it("dos valores son la misma parte solo con el mismo tipo y el mismo texto", () => {
    // The same text, one read from a result and another written: they are the same part.
    const leido: unknown = JSON.parse('["Tienda", 1]')[0];
    expect(partKey(leido)).toBe(partKey("Tienda"));
    expect(partKey("Tienda")).not.toBe(partKey("tienda"));
    expect(partKey(1)).not.toBe(partKey("1"));
    expect(partKey(null)).toBe(partKey(undefined));
    expect(partKey(null)).not.toBe(partKey("null"));
    expect(partKey(true)).not.toBe(partKey("true"));
  });

  it("al pasar del tope deja un lugar para lo que se junta", () => {
    expect(capParts([1, 2, 3], 3)).toEqual({ kept: [1, 2, 3], over: [] });
    expect(capParts([1, 2, 3, 4], 3)).toEqual({ kept: [1, 2], over: [3, 4] });
    expect(capParts([1, 2], 1)).toEqual({ kept: [], over: [1, 2] });
    expect(capParts([1, 2], 0)).toEqual({ kept: [], over: [1, 2] });
    expect(capParts([], 5)).toEqual({ kept: [], over: [] });
    // With the part that gathers already taking its place, the own is cut one earlier.
    expect(capParts([1, 2, 3], 3, true)).toEqual({ kept: [1, 2], over: [3] });
    expect(capParts([1, 2], 3, true)).toEqual({ kept: [1, 2], over: [] });
  });

  it("lee de una opción un entero, un texto y un número, o cae al de fábrica", () => {
    expect(intOf(8, 2, 24, 6)).toBe(8);
    for (const value of [1, 25, 2.5, "8", null]) expect(intOf(value, 2, 24, 6)).toBe(6);
    expect(textOf("  Estrellas ", 40)).toBe("  Estrellas ");
    expect(textOf("", 40)).toBe("");
    for (const value of ["x".repeat(41), 3, null]) expect(textOf(value, 40)).toBeNull();
    expect(written(" Estrellas ")).toBe(" Estrellas ");
    for (const value of ["", "   ", null]) expect(written(value)).toBeNull();
    expect(numberOf(0)).toBe(0);
    for (const value of ["1", null, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(numberOf(value)).toBeNull();
    }
  });
});
