import { checkChartOption } from "@mixto/charts";
import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DEFAULT_FORM } from "./choices";
import {
  MAX_MARKS,
  type Marks,
  NO_MARKS,
  partsOf,
  readMarks,
  readNames,
  type SeriesPlan,
  seriesFields,
  seriesOption,
  seriesPick,
  tellApart,
} from "./series";
import { MARK_OPTIONS, NAMES } from "./series-schema";

const result = (
  axisType: "date" | "datetime" | "text",
  keys: readonly unknown[],
  columns: Record<string, readonly unknown[]>,
  slots: Record<string, readonly string[]>,
): WidgetResult => ({
  columns: [
    { name: "eje", type: axisType, role: "dimension" },
    ...Object.keys(columns).map((name) => ({
      name,
      type: "decimal" as const,
      role: "measure" as const,
      ...(name.startsWith("tasa") ? { format: "percent" as const, decimals: 1 } : {}),
    })),
  ],
  rows: keys.map((key, i) => [key, ...Object.values(columns).map((values) => values[i])]),
  slots: { axis: ["eje"], ...slots },
  restRow: null,
  rowsBeforeLimit: keys.length,
  truncated: false,
});

const DAYS = ["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04"];
const sales = result(
  "date",
  DAYS,
  {
    venta: ["10", "20", null, null],
    plan: [null, "25", "30", "40"],
    tasa: ["0.1", "0.2", "0.3", "0.4"],
  },
  { values: ["venta"], projection: ["plan"], rates: ["tasa"] },
);

const LINE = { type: "line", projection: null, valueAxis: 0, stack: null, area: false } as const;

const plan = (over: Partial<SeriesPlan> = {}, series: Partial<SeriesPlan["series"][0]> = {}) =>
  ({
    axis: "axis",
    series: partsOf(sales, "values", [], {
      type: "line",
      projection: null,
      valueAxis: 0,
      stack: null,
      area: false,
      ...series,
    }),
    valueAxes: [{ slot: "values", form: DEFAULT_FORM }],
    horizontal: false,
    marks: NO_MARKS,
    ...over,
  }) satisfies SeriesPlan;

type Dict = Record<string, unknown>;
/** The data of a series as the widget writes them: each value with its row (ADR 0205). */
const rowed = (values: readonly unknown[]) => values.map((value, row) => ({ value, row }));
const seriesOf = (option: Dict) => option.series as Dict[];
/**
 * What a key of a series carries, or empty if the series is not there: the assertion fails just the
 * same.
 */
const inner = (owner: Dict | undefined, key: string) => (owner?.[key] ?? {}) as Dict;

describe("el gráfico de un widget de series", () => {
  it("las fechas van como categorías con la forma de fecha, en el orden en que llegan", () => {
    const option = seriesOption(sales, plan());
    expect(option.xAxis).toEqual({
      type: "category",
      data: DAYS,
      valueFormat: { kind: "date", dateStyle: "medium" },
    });
    expect(seriesOf(option)[0]).toMatchObject({
      type: "line",
      name: "venta",
      data: rowed([10, 20, null, null]),
    });
    expect(() => checkChartOption(option)).not.toThrow();
  });

  it("un instante va en un eje de tiempo, como milisegundos que no se leen corridos", () => {
    const at = ["2026-03-01T10:00:00Z", "2026-03-01T12:30:00+05:30"];
    const timed = result("datetime", at, { venta: ["1", "2"] }, { values: ["venta"] });
    const option = seriesOption(timed, { ...plan(), series: partsOf(timed, "values", [], LINE) });
    expect((option.xAxis as Dict).type).toBe("time");
    expect(seriesOf(option)[0]?.data).toEqual([
      { value: [Date.parse(at[0] ?? ""), 1], row: 0 },
      { value: [Date.parse(at[1] ?? ""), 2], row: 1 },
    ]);
    expect(() => checkChartOption(option)).not.toThrow();
  });

  it("two drawings of the same instants go from and to the same ones, whatever each draws", () => {
    const at = ["2026-03-01T10:00:00Z", "2026-03-01T11:00:00Z", "2026-03-01T14:00:00Z"];
    const timed = result("datetime", at, { venta: ["1", "2", "3"] }, { values: ["venta"] });
    const axisOf = (type: "line" | "bar", rows = timed) => {
      const series = partsOf(rows, "values", [], { ...LINE, type });
      const option = seriesOption(rows, { ...plan(), series, sameInstants: true });
      expect(() => checkChartOption(option)).not.toThrow();
      return option.xAxis;
    };
    // Half the shortest step around them.
    expect(axisOf("line")).toMatchObject({
      type: "time",
      min: Date.parse("2026-03-01T09:30:00Z"),
      max: Date.parse("2026-03-01T14:30:00Z"),
    });
    expect(axisOf("bar")).toEqual(axisOf("line"));
    // With a single one there is no step to go by.
    const lone = result("datetime", at.slice(0, 1), { venta: ["1"] }, { values: ["venta"] });
    expect(axisOf("line", lone)).not.toHaveProperty("min");
  });

  it("una fila sin valor en el eje se dibuja como «sin dato», no se pierde", () => {
    const gaps = result(
      "text",
      ["Norte", null, ""],
      { venta: ["1", "2", "3"] },
      { values: ["venta"] },
    );
    const option = seriesOption(gaps, { ...plan(), series: partsOf(gaps, "values", [], LINE) });
    expect((option.xAxis as Dict).data).toEqual(["Norte", "-", "-"]);
    expect(seriesOf(option)[0]?.data).toEqual(rowed([1, 2, 3]));
  });

  it("la proyección lleva el mismo nombre y empieza en el último punto real", () => {
    const option = seriesOption(sales, plan({}, { projection: "projection" }));
    const [real, projected] = seriesOf(option);
    expect(real).toMatchObject({ name: "venta", data: rowed([10, 20, null, null]) });
    // The projection carries the row of each point, like the real one: a category has a single row.
    expect(projected).toMatchObject({
      name: "venta",
      projected: true,
      data: rowed([null, 20, 30, 40]),
    });
    expect(real?.projected).toBeUndefined();
    expect(() => checkChartOption(option)).not.toThrow();
  });

  describe("the name of a series", () => {
    type Given = { name: string; label?: string; agg?: "min" | "max"; perDate?: "min" | "max" };
    const labelled = (...columns: Given[]) => ({
      ...sales,
      columns: columns.map((column) => ({
        type: "decimal" as const,
        role: "measure" as const,
        ...column,
      })),
      slots: { values: columns.map((column) => column.name) },
    });
    const word = (name: string, agg: string) => `${name} (${agg})`;
    const namesOf = (main: WidgetResult, given: string[] = []) =>
      tellApart(main, partsOf(main, "values", given, LINE), word).map((part) => part.name);

    it("is the label of its column, not its technical name", () => {
      expect(namesOf(labelled({ name: "temp_c", label: "Temperature" }))).toEqual(["Temperature"]);
      expect(namesOf(labelled({ name: "temp_c" }))).toEqual(["temp_c"]);
    });

    it("says the calculation when two come from the same column", () => {
      const both = labelled(
        { name: "lo", label: "Temperature", agg: "min" },
        { name: "hi", label: "Temperature", agg: "max" },
      );
      expect(namesOf(both)).toEqual(["Temperature (min)", "Temperature (max)"]);
      // The one a person named is left as they wrote it, and there is nothing left to tell apart.
      expect(namesOf(both, ["Night"])).toEqual(["Night", "Temperature"]);
    });

    it("and when the two are photos of each date, which nobody adds up", () => {
      const both = labelled(
        { name: "lo", label: "Stock", perDate: "min" },
        { name: "hi", label: "Stock", perDate: "max" },
      );
      expect(namesOf(both)).toEqual(["Stock (min)", "Stock (max)"]);
    });

    it("keeps the technical name if the calculation does not tell them apart either", () => {
      const twins = labelled(
        { name: "north", label: "Temperature", agg: "max" },
        { name: "south", label: "Temperature", agg: "max" },
      );
      expect(namesOf(twins)).toEqual(["north", "south"]);
    });
  });

  it("el nombre de la persona gana al de la columna; vacío, queda el de la columna", () => {
    expect(partsOf(sales, "values", ["Venta neta"], LINE)[0]?.name).toBe("Venta neta");
    expect(partsOf(sales, "values", [""], LINE)[0]?.name).toBe("venta");
  });

  it("dos ejes de valores: cada serie dice el suyo y cada eje lleva la forma de su primera columna", () => {
    const both = plan({
      series: [
        ...plan().series.map((part) => ({ ...part, type: "bar" as const })),
        ...partsOf(sales, "rates", [], { ...LINE, valueAxis: 1 }),
      ],
      valueAxes: [
        { slot: "values", form: DEFAULT_FORM },
        { slot: "rates", form: DEFAULT_FORM },
      ],
    });
    const option = seriesOption(sales, both);
    const axes = option.yAxis as Dict[];
    expect(axes.map((axis) => (axis.valueFormat as Dict).kind)).toEqual(["number", "percent"]);
    expect(seriesOf(option).map((series) => series.yAxisIndex)).toEqual([0, 1]);
    // The grid is that of the first axis: the second does not draw its own.
    expect(axes[0]).not.toHaveProperty("splitLine");
    expect(axes[1]?.splitLine).toEqual({ show: false });
    expect(() => checkChartOption(option)).not.toThrow();
  });

  it("de lado, las categorías van de arriba abajo en el eje vertical", () => {
    const option = seriesOption(sales, plan({ horizontal: true }, { type: "bar" }));
    expect(option.yAxis).toMatchObject({ type: "category", inverse: true, data: DAYS });
    expect((option.xAxis as Dict).type).toBe("value");
  });

  it("abrevia el eje desde un millón, como la cifra de un indicador, y el aviso va entero", () => {
    const big = result("text", ["a", "b"], { venta: ["1500000", "10"] }, { values: ["venta"] });
    const option = seriesOption(big, { ...plan(), series: partsOf(big, "values", [], LINE) });
    expect(((option.yAxis as Dict).valueFormat as Dict).compact).toBe(true);
    expect(inner(seriesOf(option)[0], "valueFormat").compact).toBe(false);
    const small = seriesOption(sales, plan());
    expect(((small.yAxis as Dict).valueFormat as Dict).compact).toBe(false);
  });
});

describe("las marcas sobre las series", () => {
  const marks: Marks = {
    references: [
      { label: "Meta", kind: "value", value: 25 },
      { label: "", kind: "average", value: null },
    ],
    valueBands: [{ label: "Sano", from: 30, to: 10 }],
    periodBands: [
      { label: "Feria", from: "2026-03-02", to: "2026-03-03" },
      { label: "Fuera", from: "2026-02-01", to: "2026-03-03" },
    ],
    annotations: [
      { label: "Récord", at: "2026-03-02", series: 0 },
      { label: "Sin punto", at: "2027-01-01", series: 0 },
      { label: "Sin serie", at: "2026-03-02", series: 4 },
    ],
  };

  it("van sobre la serie real, nunca sobre la proyección, y con la forma de la librería", () => {
    const option = seriesOption(sales, plan({ marks }, { projection: "projection" }));
    const [real, projected] = seriesOf(option);
    expect(real?.markLine).toEqual({
      data: [{ name: "Meta", yAxis: 25, valueIs: "entered" }, { type: "average" }],
    });
    expect(real?.markArea).toEqual({
      data: [
        [{ name: "Sano", yAxis: 10 }, { yAxis: 30 }],
        [{ name: "Feria", xAxis: "2026-03-02" }, { xAxis: "2026-03-03" }],
      ],
    });
    expect(real?.markPoint).toEqual({ data: [{ name: "Récord", coord: ["2026-03-02", 20] }] });
    expect(projected?.markLine).toBeUndefined();
    expect(() => checkChartOption(option)).not.toThrow();
  });

  it("de lado, el valor va en el eje horizontal y la categoría en el vertical", () => {
    const option = seriesOption(sales, plan({ marks, horizontal: true }, { type: "bar" }));
    const [bars] = seriesOf(option);
    expect(inner(bars, "markLine").data).toContainEqual({
      name: "Meta",
      xAxis: 25,
      valueIs: "entered",
    });
    expect(inner(bars, "markPoint").data).toEqual([{ name: "Récord", coord: [20, "2026-03-02"] }]);
    expect(() => checkChartOption(option)).not.toThrow();
  });

  it("en un eje de tiempo, la banda y la anotación van en el instante de su fila", () => {
    const at = ["2026-03-01T10:00:00Z", "2026-03-02T10:00:00Z"];
    const timed = result("datetime", at, { venta: ["1", "2"] }, { values: ["venta"] });
    const option = seriesOption(timed, {
      ...plan(),
      series: partsOf(timed, "values", [], LINE),
      marks: { ...NO_MARKS, annotations: [{ label: "Pico", at: at[1] ?? "", series: 0 }] },
    });
    expect(inner(seriesOf(option)[0], "markPoint").data).toEqual([
      { name: "Pico", coord: [Date.parse(at[1] ?? ""), 2] },
    ]);
    expect(() => checkChartOption(option)).not.toThrow();
  });
});

describe("las series apiladas", () => {
  const two = result(
    "text",
    ["a", "b", "c"],
    {
      uno: ["600000", "-5", null],
      dos: ["600000", "3", "1"],
      p1: [null, null, "2"],
      p2: [null, null, "4"],
    },
    { values: ["uno", "dos"], projection: ["p1", "p2"] },
  );
  const stacked = (marks: Marks = NO_MARKS) =>
    ({
      axis: "axis",
      series: partsOf(two, "values", [], { ...LINE, stack: "values", area: true }).map((part) => ({
        ...part,
        projection: "projection",
      })),
      valueAxes: [{ slot: "values", form: DEFAULT_FORM }],
      horizontal: false,
      marks,
    }) satisfies SeriesPlan;

  it("la proyección se apila con las otras proyecciones, no sobre la serie real", () => {
    const drawn = seriesOf(seriesOption(two, stacked()));
    expect(drawn.map((one) => [one.stack, one.projected ?? false])).toEqual([
      ["values", false],
      ["values:projection", true],
      ["values", false],
      ["values:projection", true],
    ]);
  });

  it("abrevia el eje por la suma de la pila, no por el valor de una serie", () => {
    const option = seriesOption(two, stacked());
    expect(((option.yAxis as Dict).valueFormat as Dict).compact).toBe(true);
  });

  it("la anotación de una serie apilada va donde termina su tramo, con el signo de la librería", () => {
    const marks = {
      ...NO_MARKS,
      annotations: [
        { label: "Arriba", at: "a", series: 1 },
        { label: "Otro signo", at: "b", series: 1 },
      ],
    };
    const option = seriesOption(two, stacked(marks));
    expect(inner(seriesOf(option)[2], "markPoint").data).toEqual([
      { name: "Arriba", coord: ["a", 1200000] },
      { name: "Otro signo", coord: ["b", 3] },
    ]);
    expect(() => checkChartOption(option)).not.toThrow();
  });
});

describe("a stack of lines with a missing value", () => {
  const water = (irrigation: readonly unknown[]): SeriesData => {
    const months = ["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01"];
    const data = result(
      "date",
      months,
      { homes: ["10", "20", "30", "40"], irrigation, industry: ["1", "2", "3", "4"] },
      { values: ["homes", "irrigation", "industry"] },
    );
    const plan: SeriesPlan = {
      axis: "axis",
      series: partsOf(data, "values", [], { ...LINE, stack: "values", area: true }),
      valueAxes: [{ slot: "values", form: DEFAULT_FORM }],
      horizontal: false,
      marks: NO_MARKS,
    };
    return seriesOf(seriesOption(data, plan)).map((one) => one.data) as SeriesData;
  };

  it("does not place what goes over the missing one, and still says its value", () => {
    const [homes, irrigation, industry] = water(["5", null, "7", "8"]);
    expect(homes?.map((point) => point.value)).toEqual([10, 20, 30, 40]);
    expect(irrigation?.map((point) => point.value)).toEqual([5, null, 7, 8]);
    expect(industry).toEqual([
      { value: 1, row: 0 },
      { value: null, said: 2, row: 1 },
      { value: 3, row: 2 },
      { value: 4, row: 3 },
    ]);
  });

  it("cuts nothing where the one below had not started or was already over", () => {
    const [, , industry] = water([null, "6", "7", null]);
    expect(industry?.map((point) => point.value)).toEqual([1, 2, 3, 4]);
  });
});

type SeriesData = { value: unknown; row: number; said?: number }[][];

describe("series en monedas o unidades distintas (ADR 0223)", () => {
  const mixed = (second: string): WidgetResult => {
    const base = result(
      "text",
      ["a"],
      { uno: ["600000"], dos: ["600000"], plan: ["700000"] },
      { values: ["uno", "dos"], projection: ["plan"] },
    );
    const currencies: Record<string, string> = { uno: "USD", dos: second, plan: second };
    return {
      ...base,
      columns: base.columns.map((column) => {
        const currency = currencies[column.name];
        return currency === undefined
          ? column
          : { ...column, format: "currency" as const, currency };
      }),
    };
  };
  const stacked = (data: WidgetResult) =>
    ({
      axis: "axis",
      series: partsOf(data, "values", [], { ...LINE, type: "bar", stack: "values" }),
      valueAxes: [{ slot: "values", form: DEFAULT_FORM }],
      horizontal: false,
      marks: NO_MARKS,
    }) satisfies SeriesPlan;
  const axisOf = (option: Dict) => (option.yAxis as Dict).valueFormat as Dict;

  it("no se apilan, el eje no nombra ninguna y cada serie sigue diciendo la suya", () => {
    const data = mixed("CLP");
    const option = seriesOption(data, stacked(data), "CLP");
    expect(seriesOf(option).map((one) => one.stack)).toEqual([undefined, undefined]);
    expect(seriesOf(option).map((one) => inner(one, "valueFormat").currency)).toEqual([
      "USD",
      "CLP",
    ]);
    expect(axisOf(option)).toMatchObject({ kind: "number", compact: false });
    expect(axisOf(option)).not.toHaveProperty("currency");
    expect(() => checkChartOption(option)).not.toThrow();
  });

  it("en la misma moneda se apilan y el eje la dice", () => {
    const data = mixed("USD");
    const option = seriesOption(data, stacked(data), "CLP");
    expect(seriesOf(option).map((one) => one.stack)).toEqual(["values", "values"]);
    expect(axisOf(option)).toMatchObject({ kind: "currency", currency: "USD", compact: true });
  });

  it("una proyección en otra moneda no parte del último real y dice la suya", () => {
    const data = mixed("CLP");
    const plan = stacked(data);
    const option = seriesOption(data, {
      ...plan,
      series: [
        { ...plan.series[0], stack: null, projection: "projection" } as (typeof plan.series)[0],
      ],
    });
    const projected = seriesOf(option)[1];
    expect(inner(projected, "valueFormat").currency).toBe("CLP");
    expect(((projected?.data ?? []) as Dict[]).map((point) => point.value)).toEqual([700000]);
  });
});

describe("la lectura de las marcas en el navegador", () => {
  const schema = z.strictObject({ ...MARK_OPTIONS, names: NAMES });

  it("da lo mismo que el esquema, y deja fuera lo que no se puede dibujar", () => {
    const given = {
      references: [{ label: "Meta", value: 7 }, { kind: "median" }, { kind: "value" }],
      valueBands: [{ label: "Sano", from: 1, to: 2 }],
      periodBands: [{ from: "a", to: "b" }],
      annotations: [{ at: "a" }, { label: "Dos", at: "b", series: 1 }],
      names: ["Venta", ""],
    };
    const parsed = schema.parse(given);
    expect(readMarks(given)).toEqual(readMarks(parsed));
    expect(readMarks(parsed)).toEqual({
      references: [
        { label: "Meta", kind: "value", value: 7 },
        { label: "", kind: "median", value: null },
      ],
      valueBands: [{ label: "Sano", from: 1, to: 2 }],
      periodBands: [{ label: "", from: "a", to: "b" }],
      annotations: [
        { label: "", at: "a", series: 0 },
        { label: "Dos", at: "b", series: 1 },
      ],
    });
    expect(readNames(parsed, "names")).toEqual(["Venta", ""]);
    expect(readMarks(schema.parse({}))).toEqual(NO_MARKS);
  });

  it("lo que el esquema rechaza, la lectura no lo dibuja", () => {
    for (const bad of [
      { references: [{ kind: "sideways" }] },
      { valueBands: [{ from: "1", to: 2 }] },
      { periodBands: [{ from: "", to: "b" }] },
      { annotations: [{ at: "a", series: -1 }] },
      { references: [{ value: 1, color: "#ff0000" }] },
      { annotations: Array.from({ length: MAX_MARKS + 1 }, () => ({ at: "a" })) },
    ]) {
      expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(readMarks({ references: [{ kind: "sideways", value: 1 }] }).references).toEqual([
      { label: "", kind: "value", value: 1 },
    ]);
    expect(
      readMarks({ valueBands: [{ from: "1", to: 2 }], periodBands: [{ from: "", to: "b" }] }),
    ).toEqual(NO_MARKS);
    expect(
      readMarks({ annotations: Array.from({ length: MAX_MARKS + 1 }, () => ({ at: "a" })) })
        .annotations,
    ).toHaveLength(MAX_MARKS);
  });
});

describe("el clic en un widget de series (ADR 0205)", () => {
  it("en un eje de tiempo, la fila es la del resultado aunque falte el instante de otra", () => {
    const at = ["2026-03-01T10:00:00Z", null, "2026-03-01T14:00:00Z"];
    const timed = result("datetime", at, { venta: ["1", "2", "3"] }, { values: ["venta"] });
    const option = seriesOption(timed, { ...plan(), series: partsOf(timed, "values", [], LINE) });
    expect(seriesOf(option)[0]?.data).toEqual([
      { value: [Date.parse(at[0] ?? ""), 1], row: 0 },
      { value: [Date.parse(at[2] ?? ""), 3], row: 2 },
    ]);
    expect(() => checkChartOption(option)).not.toThrow();
  });

  it("cada serie de la opción sabe su campo; la proyección, el de la serie que continúa", () => {
    const both: SeriesPlan = {
      ...plan({}, { projection: "projection" }),
      series: [
        ...partsOf(sales, "values", [], { ...LINE, projection: "projection" }),
        ...partsOf(sales, "rates", [], { ...LINE, type: "bar", valueAxis: 1 }),
      ],
    };
    const option = seriesOption(sales, both);
    const fields = seriesFields(sales, both);
    expect(fields).toEqual(["venta", "venta", "tasa"]);
    expect(fields).toHaveLength(seriesOf(option).length);
  });

  it("un punto emite su fila y su campo; una categoría, solo la fila", () => {
    const emitted: { row: number; value?: string }[] = [];
    const selection = {
      pick: (row: number, value?: string) =>
        emitted.push(value === undefined ? { row } : { row, value }),
      isChosen: () => false,
    };
    const pick = seriesPick(selection, ["venta", "venta", "tasa"]);
    pick?.({ row: 2, series: 2 });
    pick?.({ row: 1, series: 1 });
    pick?.({ row: 3, series: null });
    // A series that is not there chooses nothing: a field that is not known is not written.
    pick?.({ row: 0, series: 7 });
    expect(emitted).toEqual([{ row: 2, value: "tasa" }, { row: 1, value: "venta" }, { row: 3 }]);
  });

  it("sin interacciones en `select` no hay clic: la capa no escucha", () => {
    expect(seriesPick(null, ["venta"])).toBeUndefined();
  });
});

describe("the curve of a line", () => {
  const drawn = (a: readonly unknown[], b: readonly unknown[], stack: string | null) => {
    const both = result("date", DAYS, { a, b }, { values: ["a", "b"] });
    const series = partsOf(both, "values", [], { ...LINE, stack, area: true });
    const option = seriesOption(both, plan({ series, smooth: true }));
    return option.series.map((one) => "smooth" in one);
  };

  it("is there if it is asked for, also in a stack", () => {
    expect(drawn(["1", "2", "3", "4"], ["1", "2", "3", "4"], null)).toEqual([true, true]);
    expect(drawn(["1", "2", "3", "4"], ["1", "2", "3", "4"], "values")).toEqual([true, true]);
    // All of them end on the same day: each one goes over the one below.
    expect(drawn(["1", "2", "3", null], ["1", "2", "3", null], "values")).toEqual([true, true]);
  });

  it("is there also in a stack with a gap in only one of its parts: nobody asked for it straight", () => {
    expect(drawn(["1", "2", "3", "4"], ["1", null, "3", "4"], "values")).toEqual([true, true]);
    expect(drawn(["1", null, "3", "4"], ["1", "2", "3", "4"], "values")).toEqual([true, true]);
    expect(drawn(["1", "2", "3", "4"], ["1", null, "3", "4"], null)).toEqual([true, true]);
  });
});

describe("the axis of a mark (ADR 0348)", () => {
  const two = (marks: Marks, parts = 2) => {
    const all = [
      { type: "bar", valueAxis: 0 },
      { type: "line", valueAxis: 1 },
    ] as const;
    const series: SeriesPlan["series"] = all.slice(0, parts).map((part) => ({
      ...part,
      name: part.type,
      slot: "values",
      position: 0,
      projection: null,
      stack: null,
      area: false,
    }));
    const form = { format: "auto", decimals: null, abbreviate: "auto" } as const;
    const valueAxes: SeriesPlan["valueAxes"] = [
      { slot: "values", form },
      { slot: "values", form },
    ];
    const option = seriesOption(sales, plan({ marks, series, valueAxes }));
    const drawn = option.series as readonly {
      markLine?: { data: readonly { name?: string }[] };
      markArea?: { data: readonly (readonly { name?: string }[])[] };
    }[];
    return drawn.map((one) => [
      one.markLine?.data.map((line) => line.name) ?? [],
      one.markArea?.data.map((area) => area[0]?.name) ?? [],
    ]);
  };
  const sided = readMarks({
    references: [
      { label: "L", value: 1 },
      { label: "R", value: 2, axis: "right" },
      { label: "A", kind: "average", axis: "right" },
    ],
    valueBands: [
      { label: "BL", from: 1, to: 2, axis: "left" },
      { label: "BR", from: 1, to: 2, axis: "right" },
    ],
  });

  it("puts each line and band on the series of its axis", () => {
    expect(two(sided)).toEqual([
      [["L"], ["BL"]],
      [["R", "A"], ["BR"]],
    ]);
  });

  it("does not draw those of the right axis on the left one when nothing is on the right", () => {
    expect(two(sided, 1)).toEqual([[["L"], ["BL"]]]);
  });

  it("draws the most marks a list holds, all on the right", () => {
    const references = Array.from({ length: MAX_MARKS }, (_, i) => ({
      label: `${i}`,
      value: i,
      axis: "right",
    }));
    const [left, right] = two(readMarks({ references }));
    expect(left).toEqual([[], []]);
    expect(right?.[0]).toHaveLength(MAX_MARKS);
  });

  it("reads as the first axis what says nothing, or something else", () => {
    for (const axis of [undefined, "left", "middle", 1]) {
      expect(readMarks({ references: [{ value: 1, axis }] }).references).toEqual([
        { label: "", kind: "value", value: 1 },
      ]);
    }
  });
});
