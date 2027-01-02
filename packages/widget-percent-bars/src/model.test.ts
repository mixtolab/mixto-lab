import type { WidgetColumn, WidgetData, WidgetResult } from "@mixto/widgets";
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

const alone = (main: WidgetResult): WidgetData => ({ main, extra: {} });

describe("the order of what each bar is made of (ADR 0462)", () => {
  it("is the one its model says, whichever comes first", () => {
    const main = long([
      ["A", "Large", "1"],
      ["B", "Large", "1"],
      ["B", "Small", "1"],
    ]);
    const columns = main.columns.map((column) =>
      column.name === "canal" ? { ...column, ordered: ["Small", "Large"] } : column,
    );
    const names = (one: WidgetResult) =>
      readPercentBars(alone(one), 9, 9).series.map(({ name }) => name);
    // Within the second bar «Large» comes first: whoever asked for it so gets it so.
    expect(names({ ...main, columns })).toEqual(["Large", "Small"]);
    const asked = { ...main, columns, rows: [main.rows[0], main.rows[2], main.rows[1]] };
    expect(names(asked as WidgetResult)).toEqual(["Small", "Large"]);
  });
});

describe("lo que dibujan las barras al 100 %", () => {
  it("con una dimensión de series, cada valor suyo es un tramo y cada barra suma 1", () => {
    const model = readPercentBars(
      alone(
        long([
          ["Norte", "Web", "30"],
          ["Norte", "Local", 70],
          ["Sur", "Local", 20],
          ["Sur", "Web", 60],
        ]),
      ),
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
      alone(
        wide([
          ["Norte", 25, 75],
          ["Sur", "10", "30"],
        ]),
      ),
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
      alone(
        long([
          ["Norte", "Web", 10],
          ["Norte", "Web", 30],
          ["Norte", "Local", 60],
          ["Sur", "Web", 5],
        ]),
      ),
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
      alone(
        wide([
          ["Norte", -20, 50],
          ["Sur", 0, null],
        ]),
      ),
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
    const model = readPercentBars(alone(long(rows)), 3, 2);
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
      alone(
        long([
          ["Norte", "Web", 10],
          ["Norte", "Web", 30],
          ["Norte", "Local", 60],
          ["Sur", "Web", 5],
          ["Sur", "Local", -2],
          ["Este", "Web", 7],
          ["Oeste", "Web", 1],
        ]),
      ),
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
      alone(
        long([
          ["Norte", "Web", 10],
          ["Norte", "Local", 5],
        ]),
      ),
      12,
      1,
    );
    expect(capped.series.map((s) => [s.rest, s.rows])).toEqual([[true, [null]]]);
  });

  it("sin dimensión de series, los tramos de una categoría son de la misma fila, cada uno con su medida", () => {
    const model = readPercentBars(
      alone(
        wide([
          ["Norte", 20, 50],
          ["Sur", 0, 10],
        ]),
      ),
      12,
      6,
    );
    expect(model.series.map((s) => [s.name, s.rows, s.measure])).toEqual([
      ["contado", [0, null], 0],
      ["credito", [0, 1], 1],
    ]);
  });

  it("sin filas no hay barras ni series", () => {
    const model = readPercentBars(alone(long([])), 12, 6);
    expect(model.categories).toEqual([]);
    expect(model.series).toEqual([]);
  });
});

describe("when the parts of a bar do not add up to it (ADR 0403)", () => {
  const AVG: Partial<WidgetColumn> = { agg: "avg" };
  const DISTINCT: Partial<WidgetColumn> = { agg: "count_distinct" };
  const withMeasure = (main: WidgetResult, measure: Partial<WidgetColumn>): WidgetResult => ({
    ...main,
    columns: main.columns.map((column) =>
      column.role === "measure" ? { ...column, ...measure } : column,
    ),
  });
  const rows = [
    ["Norte", "Web", 30],
    ["Norte", "Local", 70],
    ["Sur", "Web", 20],
    ["Sur", "Local", 60],
  ];
  /** What the source says of each bar and of each series. */
  const told = (bars: unknown[][], series: unknown[][], measure = DISTINCT): WidgetData => {
    const main = withMeasure(long(rows), measure);
    const without = (name: string, slot: string, left: unknown[][]): WidgetResult => ({
      ...main,
      columns: main.columns.filter((column) => column.name !== name),
      rows: left,
      slots: Object.fromEntries(Object.entries(main.slots).filter(([one]) => one !== slot)),
    });
    return {
      main,
      extra: {},
      wholes: {
        bars: without("canal", "series", bars),
        series: without("tienda", "category", series),
      },
    };
  };
  const BARS = [
    ["Norte", 100],
    ["Sur", 80],
  ];
  const SERIES = [
    ["Web", 50],
    ["Local", 130],
  ];

  it("there is no 100 % of an average, nor of people who are in two parts", () => {
    expect(readPercentBars(told(BARS, SERIES, AVG), 12, 6).apart).toBe(true);
    expect(
      readPercentBars(
        told(
          [
            ["Norte", 82],
            ["Sur", 80],
          ],
          SERIES,
        ),
        12,
        6,
      ).apart,
    ).toBe(true);
    expect(readPercentBars(told(BARS, SERIES), 12, 6)).toMatchObject({ apart: false, over: 0 });
  });

  it("the bars past the cap are only put together when each series adds up over them", () => {
    const three = told(
      [...BARS, ["Este", 10]],
      [
        ["Web", 41],
        ["Local", 130],
      ],
    );
    const main = { ...three.main, rows: [...three.main.rows, ["Este", "Web", 10]] };
    const apart = readPercentBars({ ...three, main }, 2, 6);
    expect(apart).toMatchObject({ apart: false, over: 2 });
    expect(apart.categories).toEqual([{ name: "Norte", rest: false }]);

    const together = told(
      [...BARS, ["Este", 10]],
      [
        ["Web", 60],
        ["Local", 130],
      ],
    );
    const whole = readPercentBars({ ...together, main }, 2, 6);
    expect(whole.over).toBe(0);
    expect(whole.categories.at(-1)).toEqual({ name: null, rest: true });
  });

  it("two measures of one row stay side by side, and two rows of one bar do not", () => {
    const main = withMeasure(
      wide([
        ["Norte", 25, 75],
        ["Sur", 10, 30],
      ]),
      AVG,
    );
    expect(readPercentBars(alone(main), 12, 6).apart).toBe(false);
    const twice = { ...main, rows: [...main.rows, ["Sur", 20, 20]] };
    expect(readPercentBars(alone(twice), 12, 6).apart).toBe(true);
  });
});
