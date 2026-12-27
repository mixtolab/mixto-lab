/** La lectura del navegador (`options.ts`) y el esquema (`index.ts`) dicen lo mismo. */
import { MAX_SERIES, MAX_SERIES_NAME } from "@mixto/widgets-kit/series";
import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { readOptions } from "./options";

const schema = widget.versions[1]?.options;

const SPECS: readonly Record<string, unknown>[] = [
  { layers: [{ kind: "bar" }] },
  {
    layers: [
      { kind: "area", name: "Venta", stack: "pila" },
      { kind: "line", name: "Plan" },
      { kind: "bar", stack: null },
    ],
    format: "currency",
    decimals: 2,
    abbreviate: "never",
  },
];

describe("declarative-chart: las opciones", () => {
  for (const [index, spec] of SPECS.entries()) {
    it(`leen lo mismo que el esquema (${index})`, () => {
      const parsed = schema?.parse(spec);
      expect(readOptions(spec)).toEqual(readOptions(parsed));
      const layers = (parsed as { layers: unknown[] }).layers;
      expect(readOptions(spec).layers).toHaveLength(layers.length);
    });
  }

  it("una capa que no se reconoce corta la lista: las que siguen no toman su lugar", () => {
    expect(readOptions({ layers: [{ kind: "pie" }, { kind: "bar" }] }).layers).toEqual([]);
  });

  it("una pila que el esquema no acepta se lee como sin pila", () => {
    for (const stack of ["Mayúscula", "con espacio", "a".repeat(41), "", 3]) {
      expect(readOptions({ layers: [{ kind: "bar", stack }] }).layers[0]?.stack).toBe(null);
    }
  });

  it("la lectura tiene los mismos topes de capas y de nombre que el esquema", () => {
    const many = Array.from({ length: MAX_SERIES + 3 }, () => ({ kind: "bar" }));
    expect(readOptions({ layers: many }).layers).toHaveLength(MAX_SERIES);
    const long = "x".repeat(MAX_SERIES_NAME + 20);
    expect(readOptions({ layers: [{ kind: "bar", name: long }] }).layers[0]?.name).toHaveLength(
      MAX_SERIES_NAME,
    );
  });

  it("una línea nunca se apila, aunque le llegue una pila", () => {
    expect(readOptions({ layers: [{ kind: "line", stack: "pila" }] }).layers[0]?.stack).toBe(null);
  });
});
