import { describe, expect, it } from "vitest";
import { CHART_IDS } from "./charts";
import { datasets, LONG_SERIES_POINTS, SCATTER_POINTS } from "./data";
import { MESSAGES } from "./i18n";

describe("datos inventados", () => {
  it("salen iguales en cada corrida", () => {
    expect(datasets()).toEqual(datasets());
  });

  it("hay un conjunto por gráfico y los dos grandes tienen su tamaño", () => {
    const data = datasets();
    expect(Object.keys(data).sort()).toEqual([...CHART_IDS].sort());
    expect(data.long).toHaveLength(LONG_SERIES_POINTS);
    expect(data.scatter).toHaveLength(SCATTER_POINTS);
    expect(data.long.every((row) => Number.isFinite(row.value))).toBe(true);
    expect(data.scatter.every((row) => Number.isFinite(row.x) && Number.isFinite(row.y))).toBe(
      true,
    );
  });

  it("los dos idiomas tienen las mismas claves y las listas el mismo largo", () => {
    const shape = (value: unknown): unknown => {
      if (typeof value === "string") return value.trim() !== "";
      if (Array.isArray(value)) return value.map(shape);
      return Object.fromEntries(
        Object.entries(value as object)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, inner]) => [key, shape(inner)]),
      );
    };
    expect(shape(MESSAGES.en)).toEqual(shape(MESSAGES.es));
    expect(JSON.stringify(shape(MESSAGES.es))).not.toContain("false");
  });
});
