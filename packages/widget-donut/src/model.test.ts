import type { WidgetColumn, WidgetData, WidgetResult } from "@mixto/widgets";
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

const alone = (main: WidgetResult): WidgetData => ({ main, extra: {} });

describe("lo que dibuja la dona", () => {
  it("una parte por fila, en su orden, con su parte del total", () => {
    const model = readDonut(
      alone(
        result([
          ["Tienda", "60"],
          ["Web", 30],
          ["Mayorista", "10.0"],
        ]),
      ),
      8,
    );
    expect(model.slices.map((s) => [s.name, s.value, s.share, s.rest])).toEqual([
      ["Tienda", 60, 0.6, false],
      ["Web", 30, 0.3, false],
      ["Mayorista", 10, 0.1, false],
    ]);
    expect(model.whole).toBe(100);
    expect(model.skipped).toBe(0);
    expect(model.categoryColumn?.name).toBe("canal");
    expect(model.valueColumn?.name).toBe("venta");
  });

  it("lo que no es mayor que cero no se dibuja, y lo negativo sí entra al total", () => {
    const model = readDonut(
      alone(
        result([
          ["A", "80"],
          ["B", "-50"],
          ["C", 0],
          ["D", null],
          ["E", "20"],
          ["F", "abc"],
        ]),
      ),
      8,
    );
    expect(model.slices.map((s) => s.name)).toEqual(["A", "E"]);
    expect(model.whole).toBe(50);
    expect(model.below).toEqual({ count: 1, value: -50 });
    expect(model.skipped).toBe(3);
    // 80 of 50 is not a share of anything; how much of the ring each one takes is of what is drawn.
    expect(model.slices.map((s) => [s.share, s.turn])).toEqual([
      [null, 0.8],
      [null, 0.2],
    ]);
  });

  it("takes what is below zero off a single part, and off what goes past the cap", () => {
    const single = readDonut(
      alone(
        result([
          ["Sales", "9007199254740993"],
          ["Returns", "-3"],
        ]),
      ),
      8,
    );
    expect(single.whole).not.toBe("9007199254740993");
    const rows = [...Array.from({ length: 6 }, (_, i) => [`Part ${i}`, 10]), ["Returns", -25]];
    const capped = readDonut(alone(result(rows)), 3);
    expect(capped.slices.map((s) => s.value)).toEqual([10, 10, 40]);
    expect(capped.whole).toBe(35);
    // The engine's «rest» may be the one below zero.
    expect(readDonut(alone(result(rows, 6)), 8)).toMatchObject({ whole: 35, below: { count: 1 } });
  });

  it("lo que pasa del tope se junta en una sola parte, y nunca se dibujan más que el tope", () => {
    const rows = Array.from({ length: 10 }, (_, i) => [`Canal ${i + 1}`, 10]);
    const model = readDonut(alone(result(rows)), 4);
    expect(model.slices).toHaveLength(4);
    expect(model.slices.map((s) => s.name)).toEqual(["Canal 1", "Canal 2", "Canal 3", null]);
    expect(model.slices[3]).toMatchObject({ rest: true, value: 70, row: null, share: 0.7 });
    expect(model.whole).toBe(100);
  });

  it("el resto del motor de forma va al final y se junta con lo que pasó del tope", () => {
    const rows = [
      ["A", 40],
      [null, 25],
      ["B", 20],
      ["C", 10],
      ["D", 5],
    ];
    const whole = readDonut(alone(result(rows, 1)), 8);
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
    const capped = readDonut(alone(result(rows, 1)), 3);
    expect(capped.slices.map((s) => [s.name, s.value, s.rest, s.row])).toEqual([
      ["A", 40, false, 0],
      ["B", 20, false, 2],
      [null, 40, true, null],
    ]);
  });

  it("una fila sin dimensión que no es el resto es una parte propia", () => {
    const model = readDonut(
      alone(
        result([
          [null, 5],
          ["A", 5],
        ]),
      ),
      8,
    );
    expect(model.slices.map((s) => [s.name, s.rest])).toEqual([
      [null, false],
      ["A", false],
    ]);
  });

  it("una sola parte conserva su valor como llegó, para escribirlo sin perder cifras", () => {
    const model = readDonut(alone(result([["Única", "9007199254740993"]])), 8);
    expect(model.whole).toBe("9007199254740993");
    expect(model.slices[0]?.share).toBe(1);
  });

  it("sin filas que se puedan dibujar no hay partes", () => {
    const model = readDonut(
      alone(
        result([
          ["A", 0],
          ["B", null],
        ]),
      ),
      8,
    );
    expect(model.slices).toEqual([]);
    expect(model.skipped).toBe(2);
    expect(readDonut(alone(result([])), 8).slices).toEqual([]);
  });
});

describe("los colores de la dona con las opciones de fábrica (ADR 0193)", () => {
  it("con más partes que colores, ninguna parte repite color, tampoco vecinas en el anillo", () => {
    for (const count of [5, 6, 7, 8, 13, 30]) {
      const rows = Array.from({ length: count }, (_, i) => [`Parte ${i + 1}`, 100 - i]);
      const slices = readDonut(alone(result(rows)), DEFAULT_OPTIONS.maxSlices).slices;
      const colors = slices.map((_, i) => paletteFill(i));
      expect(new Set(colors).size).toBe(colors.length);
      // The last and the first touch: the ring goes all the way round.
      expect(colors.at(-1) === colors[0] && colors.length > 1).toBe(false);
    }
  });
});

describe("when the parts do not add up to the whole (ADR 0403)", () => {
  const told = (
    rows: unknown[][],
    whole: unknown,
    measure: Partial<WidgetColumn> = { agg: "avg" },
    restRow: number | null = null,
  ): WidgetData => {
    const main = result(rows, restRow);
    const columns = main.columns.map((column) =>
      column.role === "measure" ? { ...column, ...measure } : column,
    );
    return {
      main: { ...main, columns },
      extra: {},
      wholes: {
        whole:
          whole === null
            ? null
            : {
                ...main,
                columns: columns.slice(1),
                rows: [[whole]],
                slots: { value: ["venta"] },
                restRow: null,
              },
      },
    };
  };
  const stores = [
    ["Barrio", "14.36"],
    ["Central", "9.79"],
    ["Móvil", "16.66"],
  ];

  it("says the average of everything, and not the sum of the averages", () => {
    const model = readDonut(told(stores, "12.23"), 8);
    expect(model).toMatchObject({ adds: false, whole: "12.23", kind: "average" });
    expect(model.slices.map((slice) => slice.share)).toEqual([null, null, null]);
    // Each one still takes the room of its figure.
    expect(model.slices.reduce((sum, { turn }) => sum + turn, 0)).toBeCloseTo(1);
  });

  it("counts once whoever is in two parts", () => {
    const distinct = { agg: "count_distinct" } as const;
    expect(
      readDonut(
        told(
          [
            ["A", 3],
            ["B", 4],
          ],
          5,
          distinct,
        ),
        8,
      ),
    ).toMatchObject({
      adds: false,
      whole: 5,
    });
    const apart = readDonut(
      told(
        [
          ["A", 3],
          ["B", 4],
        ],
        7,
        distinct,
      ),
      8,
    );
    expect(apart).toMatchObject({ adds: true, whole: 7, kind: "total" });
    expect(apart.slices[0]?.share).toBeCloseTo(3 / 7);
  });

  it("does not invent the figure of the parts past the cap: it says how many they are", () => {
    const model = readDonut(told(stores, "12.23"), 2);
    expect(model.slices.map((slice) => slice.name)).toEqual(["Barrio"]);
    expect(model.over).toBe(2);
    // What the engine gathered brings its own figure, and is drawn.
    const rest = [
      ["Barrio", 14],
      [null, 11],
    ];
    const gathered = readDonut(told(rest, 12, { agg: "avg" }, 1), 8);
    expect(gathered.slices.map((slice) => [slice.raw, slice.rest])).toEqual([
      [14, false],
      [11, true],
    ]);
    expect(gathered.over).toBe(0);
  });

  it("says no figure when the source did not give it", () => {
    expect(readDonut(told(stores, null), 8)).toMatchObject({ adds: false, whole: null });
  });
});
