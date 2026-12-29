import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { lineAt, quadrantOf, readScatter } from "./model";

const result = (rows: unknown[][], grouped = true): WidgetResult => ({
  columns: [
    { name: "tienda", type: "text", role: "dimension" },
    { name: "zona", type: "text", role: "dimension" },
    { name: "trafico", type: "integer", role: "measure" },
    { name: "conversion", type: "decimal", role: "measure" },
  ],
  rows,
  slots: grouped
    ? { x: ["trafico"], y: ["conversion"], label: ["tienda"], group: ["zona"] }
    : { x: ["trafico"], y: ["conversion"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

const AVERAGE = {
  x: { line: "average", value: null },
  y: { line: "average", value: null },
} as const;
const ROWS = [
  ["Alameda", "Norte", 100, "0.10"],
  ["Brisas", "Norte", 300, "0.30"],
  ["Cerro", "Sur", 100, "0.30"],
  ["Dunas", "Sur", 300, "0.10"],
];

describe("lo que dibuja la dispersión", () => {
  it("un punto por fila, en su grupo, con su cuadrante y la cuenta de cada uno", () => {
    const model = readScatter(result(ROWS), AVERAGE, 500, 6);
    expect(model.xLine).toBe(200);
    expect(model.yLine).toBeCloseTo(0.2, 12);
    expect(
      model.groups.map((g) => [
        g.name,
        g.points.map((p) => [
          p.label,
          quadrantOf(p.x, p.y, model.xLine ?? Number.NaN, model.yLine ?? Number.NaN),
        ]),
      ]),
    ).toEqual([
      [
        "Norte",
        [
          ["Alameda", "bottomLeft"],
          ["Brisas", "topRight"],
        ],
      ],
      [
        "Sur",
        [
          ["Cerro", "topLeft"],
          ["Dunas", "bottomRight"],
        ],
      ],
    ]);
    expect(model.counts).toEqual({ topRight: 1, topLeft: 1, bottomLeft: 1, bottomRight: 1 });
    expect(model.drawn).toBe(4);
    expect(model.groups[0]?.points[0]).toMatchObject({ x: 100, y: 0.1 });
  });

  it("sin las ranuras de nombre y de grupo hay un solo grupo sin nombre", () => {
    const model = readScatter(result(ROWS, false), AVERAGE, 500, 6);
    expect(model.groups).toHaveLength(1);
    expect(model.groups[0]?.name).toBeUndefined();
    expect(model.groups[0]?.points[0]?.label).toBeUndefined();
    expect(model.labelColumn).toBeUndefined();
  });

  it("la línea sale del promedio, de la mediana o de un valor a mano; sin ella no hay cuadrantes", () => {
    expect(lineAt([1, 2, 9], { line: "average", value: null })).toBe(4);
    expect(lineAt([9, 1, 2], { line: "median", value: null })).toBe(2);
    expect(lineAt([4, 1, 3, 2], { line: "median", value: null })).toBe(2.5);
    expect(lineAt([1, 2], { line: "value", value: 7 })).toBe(7);
    expect(lineAt([1, 2], { line: "value", value: null })).toBeNull();
    expect(lineAt([1, 2], { line: "none", value: 7 })).toBeNull();
    expect(lineAt([], { line: "average", value: null })).toBeNull();
    expect(lineAt([], { line: "median", value: null })).toBeNull();

    const half = readScatter(
      result(ROWS),
      { x: { line: "value", value: 150 }, y: { line: "none", value: null } },
      500,
      6,
    );
    expect(half.xLine).toBe(150);
    expect(half.yLine).toBeNull();
    expect(half.counts).toBeNull();
  });

  it("un punto sobre una línea cuenta arriba o a la derecha", () => {
    expect(quadrantOf(5, 5, 5, 5)).toBe("topRight");
    expect(quadrantOf(4, 5, 5, 5)).toBe("topLeft");
    expect(quadrantOf(5, 4, 5, 5)).toBe("bottomRight");
    expect(quadrantOf(4, 4, 5, 5)).toBe("bottomLeft");
  });

  it("una fila sin alguna de sus dos medidas no se dibuja ni mueve las líneas, y se cuenta", () => {
    const model = readScatter(
      result([...ROWS, ["Eco", "Sur", null, "0.9"], ["Faro", "Sur", 900, "abc"]]),
      AVERAGE,
      500,
      6,
    );
    expect(model.skipped).toBe(2);
    expect(model.drawn).toBe(4);
    expect(model.xLine).toBe(200);
  });

  it("pasado el tope de puntos los que siguen no se dibujan y se cuentan", () => {
    const rows = Array.from({ length: 25 }, (_, i) => [`Tienda ${i}`, "Norte", i, i]);
    const model = readScatter(result(rows), AVERAGE, 10, 6);
    expect(model.drawn).toBe(10);
    expect(model.hidden).toBe(15);
    expect(model.groups.flatMap((g) => g.points)).toHaveLength(10);
    // The lines come from what is drawn: the average from 0 to 9.
    expect(model.xLine).toBe(4.5);
  });

  it("los grupos que pasan del tope se juntan en uno, sin perder puntos", () => {
    const rows = ["A", "B", "C", "D"].map((zona, i) => [`Tienda ${i}`, zona, i, i]);
    const model = readScatter(result(rows), AVERAGE, 500, 3);
    expect(model.groups.map((g) => [g.name, g.rest, g.points.length])).toEqual([
      ["A", false, 1],
      ["B", false, 1],
      [null, true, 2],
    ]);
  });
});
