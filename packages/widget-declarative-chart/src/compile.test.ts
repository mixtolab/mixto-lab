/**
 * Lo que el esquema acepta compila a una opción que la capa acepta, y lo que solo se ve con datos
 * se rechaza antes de dibujar, con su campo (ADR 0210).
 */
import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it, vi } from "vitest";
import { compileSpec } from "./compile";
import { LAYER_KINDS, readOptions } from "./options";

const charts = vi.hoisted(() => ({ reject: null as string | null }));
vi.mock("@mixto/charts", async (original) => {
  const real = await original<typeof import("@mixto/charts")>();
  return {
    ...real,
    checkChartOption: (option: Parameters<typeof real.checkChartOption>[0]) => {
      if (charts.reject !== null) throw new real.ChartOptionError(charts.reject, "a test refusal");
      real.checkChartOption(option);
    },
  };
});

function result(count: number): WidgetResult {
  const fields = Array.from({ length: count }, (_, i) => `v${i}`);
  return {
    columns: [
      { name: "mes", type: "date", role: "dimension" },
      ...fields.map((name) => ({ name, type: "decimal" as const, role: "measure" as const })),
    ],
    rows: [
      ["2026-01-01", ...fields.map(() => "10")],
      ["2026-02-01", ...fields.map(() => "-4")],
    ],
    slots: { axis: ["mes"], values: fields },
    restRow: null,
    rowsBeforeLimit: 2,
    truncated: false,
  };
}

const compile = (options: Record<string, unknown>, data = result(1)) =>
  compileSpec(data, readOptions(options), options);

describe("lo que el esquema acepta, la capa lo acepta", () => {
  const stacks = (kind: string, stack: string | null) => (kind === "line" ? {} : { stack });
  for (const first of LAYER_KINDS) {
    for (const second of LAYER_KINDS) {
      for (const pile of [null, "pila"]) {
        it(`${first} y ${second}, pila ${pile}`, () => {
          const options = {
            layers: [
              { kind: first, ...stacks(first, pile) },
              { kind: second, ...stacks(second, first === second ? pile : null) },
              { kind: second, name: "Tercera" },
            ],
            references: [{ label: "Meta", kind: "average" }],
            valueBands: [{ label: "Banda", from: 0, to: 5 }],
            periodBands: [{ label: "Tramo", from: "2026-01-01", to: "2026-02-01" }],
            annotations: [{ label: "Nota", at: "2026-02-01", series: 2 }],
          };
          const compiled = compile(options, result(3));
          expect(compiled.ok).toBe(true);
          if (!compiled.ok) return;
          expect(compiled.option.series.map((one) => one.type)).toEqual(
            [first, second, second].map((kind) => (kind === "bar" ? "bar" : "line")),
          );
          // Un solo eje vertical por gráfico (reglas de los gráficos, ADR 0198).
          expect(Array.isArray(compiled.option.yAxis)).toBe(false);
        });
      }
    }
  }

  it("la pila y el relleno de cada capa llegan a la opción", () => {
    const compiled = compile(
      {
        layers: [
          { kind: "area", stack: "a" },
          { kind: "area", stack: "a" },
          { kind: "bar", stack: "b" },
          { kind: "line" },
        ],
      },
      result(4),
    );
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const series = compiled.option.series as readonly { stack?: unknown; areaStyle?: unknown }[];
    expect(series.map((one) => one.stack ?? null)).toEqual(["a", "a", "b", null]);
    expect(series.map((one) => one.areaStyle !== undefined)).toEqual([true, true, false, false]);
  });

  it("un nombre con marcado llega a la capa como texto, sin tocar", () => {
    const name = "<img src=x onerror=alert(1)> {a}";
    const compiled = compile({ layers: [{ kind: "line", name }] });
    expect(compiled.ok && compiled.option.series[0]?.name).toBe(name);
  });

  it("la línea de un valor fijo dice que lo puso la persona, y la de cálculo no (regla valueIs)", () => {
    const compiled = compile({
      layers: [{ kind: "area" }],
      references: [
        { label: "Meta", kind: "value", value: 7.5 },
        { label: "Promedio", kind: "average" },
      ],
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const [first] = compiled.option.series;
    const lines = (first?.markLine as { data?: unknown } | undefined)?.data;
    expect(lines).toEqual([
      { name: "Meta", yAxis: 7.5, valueIs: "entered" },
      { name: "Promedio", type: "average" },
    ]);
  });

  it("sin nombre, la capa lleva el de su columna", () => {
    const compiled = compile({ layers: [{ kind: "bar" }] });
    expect(compiled.ok && compiled.option.series[0]?.name).toBe("v0");
  });
});

describe("lo que solo se ve con datos se rechaza antes de dibujar", () => {
  it("más capas que columnas en su ranura", () => {
    const compiled = compile({ layers: [{ kind: "bar" }, { kind: "line" }] });
    expect(compiled).toEqual({
      ok: false,
      problem: { reason: "layers_mismatch", field: "/layers", params: { layers: 2, columns: 1 } },
    });
  });

  it("una capa que no se reconoce no corre a las demás de lugar", () => {
    const compiled = compile({ layers: [{ kind: "pie" }, { kind: "bar" }] }, result(2));
    expect(compiled).toMatchObject({ ok: false, problem: { reason: "layers_mismatch" } });
  });

  it("una anotación sobre una capa que no existe", () => {
    const compiled = compile({
      layers: [{ kind: "bar" }],
      annotations: [
        { label: "Bien", at: "2026-01-01", series: 0 },
        { label: "Mal", at: "x", series: 1 },
      ],
    });
    expect(compiled).toEqual({
      ok: false,
      problem: {
        reason: "unknown_series",
        field: "/annotations/1/series",
        params: { series: 1, layers: 1 },
      },
    });
  });

  it("una pila con barras y áreas", () => {
    const compiled = compile(
      {
        layers: [
          { kind: "bar", stack: "a" },
          { kind: "area", stack: "a" },
        ],
      },
      result(2),
    );
    expect(compiled).toMatchObject({
      ok: false,
      problem: { reason: "mixed_stack", field: "/layers/1/stack", params: { stack: "a" } },
    });
  });

  it("si la capa rechaza lo compilado, se dice qué ruta", () => {
    charts.reject = "series[0].name";
    try {
      expect(compile({ layers: [{ kind: "bar" }] })).toEqual({
        ok: false,
        problem: { reason: "layer_rejected", field: "", params: { path: "series[0].name" } },
      });
    } finally {
      charts.reject = null;
    }
  });
});
