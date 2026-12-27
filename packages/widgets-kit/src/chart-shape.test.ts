import type { WidgetColumn } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { chartShape, largestOf, shapeOf } from "./chart-shape";
import { DEFAULT_FORM } from "./choices";

const money: WidgetColumn = {
  name: "ventas",
  type: "decimal",
  role: "measure",
  format: "currency",
  decimals: 2,
};

describe("la forma de los valores de un gráfico", () => {
  it("es la de la columna, y una columna de texto no tiene forma", () => {
    expect(shapeOf(money)).toMatchObject({ kind: "currency", decimals: 2, compact: false });
    expect(shapeOf({ name: "zona", type: "text", role: "dimension" })).toBeNull();
    expect(shapeOf(undefined)).toBeNull();
  });

  it("abrevia sola desde un millón y entonces suelta los decimales de la columna", () => {
    expect(chartShape(money, DEFAULT_FORM, 999_999)).toMatchObject({ compact: false, decimals: 2 });
    expect(chartShape(money, DEFAULT_FORM, -1_000_000)).toMatchObject({
      compact: true,
      decimals: null,
    });
  });

  it("lo que elige la persona va encima: forma, decimales y abreviar", () => {
    const chosen = { format: "number", decimals: 1, abbreviate: "always" } as const;
    expect(chartShape(money, chosen, 10)).toMatchObject({
      kind: "number",
      decimals: 1,
      compact: true,
    });
    expect(chartShape(money, { ...DEFAULT_FORM, abbreviate: "never" }, 5e9)).toMatchObject({
      compact: false,
    });
  });

  it("el mayor valor es en absoluto", () => {
    expect(largestOf([3, -7, 5])).toBe(7);
    expect(largestOf([])).toBe(0);
  });
});
