/**
 * What the chart could not draw is refused when the page is checked, not only in the cell (ADR 0346).
 * The page goes through the same check as saving and publishing, with the real type.
 */
import { createWidgetRegistry, validatePageWidgets } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const registry = createWidgetRegistry();
registry.register(widget, "catalog");

const columns = (count: number) => Array.from({ length: count }, (_, i) => `v${i}`);

function problems(options: object, values: readonly string[], bound = values) {
  const layout = { x: 0, y: 0, w: 12, h: 3 };
  const result = validatePageWidgets(
    {
      schemaVersion: 1,
      title: "Ventas de prueba",
      datasets: { ventas: { id: "0197a000-0000-7000-8000-000000000001" } },
      variables: {},
      widgets: [
        {
          id: "grafico",
          type: "declarative-chart",
          typeVersion: 1,
          layout: { phone: layout, tablet: layout, desktop: layout },
          options,
          data: {
            dataset: "ventas",
            params: {},
            shape: {
              groupBy: ["dia"],
              measures: values.map((name) => ({ name, agg: "sum", field: "venta" })),
            },
            slots: { axis: ["dia"], ...(bound.length > 0 ? { values: bound } : {}) },
          },
        },
      ],
    },
    registry,
  );
  return result.ok ? [] : result.problems.map((p) => [p.path, p.reason]);
}

const lines = (count: number) => Array.from({ length: count }, () => ({ kind: "line" }));
const AT = "/widgets/0/options";

describe("las reglas del gráfico al guardar", () => {
  it("una capa con una columna y seis con seis pasan", () => {
    expect(problems({ layers: lines(1) }, columns(1))).toEqual([]);
    expect(problems({ layers: lines(6) }, columns(6))).toEqual([]);
  });

  it.each([
    [2, 1],
    [1, 2],
    [6, 1],
    [1, 6],
  ])("%i capas con %i columnas no pasan", (layers, values) => {
    expect(problems({ layers: lines(layers) }, columns(values))).toEqual([
      [`${AT}/layers`, "layers_mismatch"],
    ]);
  });

  it("una pila que mezcla clases no pasa, y señala la primera capa de otra clase", () => {
    const layers = [
      { kind: "area", stack: "a" },
      { kind: "bar", stack: "a" },
    ];
    expect(problems({ layers }, columns(2))).toEqual([[`${AT}/layers/1/stack`, "mixed_stack"]]);
  });

  it("una anotación sobre una capa que no está no pasa", () => {
    const annotations = [
      { label: "Bien", at: "x", series: 0 },
      { label: "Mal", at: "x", series: 1 },
    ];
    expect(problems({ layers: lines(1), annotations }, columns(1))).toEqual([
      [`${AT}/annotations/1/series`, "unknown_series"],
    ]);
  });

  it("dice todo lo que falla, no solo lo primero", () => {
    const layers = [
      { kind: "area", stack: "a" },
      { kind: "bar", stack: "a" },
    ];
    const annotations = [{ label: "Mal", at: "x", series: 5 }];
    const found = problems({ layers, annotations }, columns(3));
    expect(found).toHaveLength(3);
    expect(found).toEqual(
      expect.arrayContaining([
        [`${AT}/annotations/0/series`, "unknown_series"],
        [`${AT}/layers`, "layers_mismatch"],
        [`${AT}/layers/1/stack`, "mixed_stack"],
      ]),
    );
  });

  it("sin columnas se pide la ranura y no se cuentan las capas", () => {
    expect(problems({ layers: lines(2) }, columns(1), [])).toEqual([
      ["/widgets/0/data/slots/values", "required"],
    ]);
  });
});
