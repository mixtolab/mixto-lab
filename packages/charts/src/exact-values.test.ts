/**
 * El texto exacto de un gráfico con la función de verdad. Los textos están escritos a mano y valen
 * para la versión de Node que fija el ADR 0164. La zona del espacio de estas pruebas tiene media
 * hora de diferencia (+05:30): el instante de cada dato no se escribe con la hora del proceso.
 */
import { chartTheme, createFormatter, factoryTheme, type ValueFormat } from "@mixto/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChart } from "./chart";
import type { ChartOption } from "./option";
import { drawFrames, type Frames, SVG_SURFACE, svgOf, withTooltip } from "./testing/draw";
import type { ChartValues } from "./value-format";

let restore: () => void;
beforeAll(() => {
  restore = withTooltip();
});
afterAll(() => restore());

const theme = chartTheme(factoryTheme, "light");
const REASONS = { invalid: "Valor no válido" } as Record<string, string>;
const values = (locale: string): ChartValues => ({
  format: createFormatter({ locale, timeZone: "Asia/Calcutta", currency: "EUR" }),
  reasonText: (reason) => REASONS[reason] ?? reason,
  weekStart: 1,
});

const texts = (list: string[]) =>
  new Set(
    list.flatMap((svg) =>
      [...svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map(([, text = ""]) =>
        text.replaceAll("&#160;", " ").replaceAll("&lt;", "<").replaceAll("&gt;", ">"),
      ),
    ),
  );
const all = (frames: Frames) =>
  texts([frames.rest, ...frames.tooltip, ...frames.hovered, ...frames.highlighted]);
const draw = (option: ChartOption, locale = "es") => all(drawFrames(theme, option, values(locale)));

const shown = { show: true };
const money: ValueFormat = { kind: "currency", decimals: null, compact: false };
const nbsp = (text: string) => text.replaceAll("_", " ");
const tidy = (drawn: Set<string>) => new Set([...drawn].map((t) => t.replaceAll(" ", "_")));
const loose = (drawn: Set<string>) => [...drawn].map((t) => t.replaceAll(nbsp("_"), "_"));

const bars = (extra: Partial<ChartOption> = {}): ChartOption => ({
  tooltip: { trigger: "axis", transitionDuration: 0, axisPointer: { type: "cross" } },
  xAxis: { type: "category", data: ["Uno", "Dos"] },
  yAxis: { type: "value" },
  series: [{ type: "bar", name: "Norte", label: shown, data: [12345.5, 40000] }],
  ...extra,
});

describe("una forma corta sobre una escala (ADR 0261)", () => {
  const short: ValueFormat = { kind: "number", decimals: null, compact: false, short: true };
  const points = (y: readonly number[], extra: Partial<ChartOption> = {}): ChartOption => ({
    tooltip: { trigger: "item", transitionDuration: 0 },
    xAxis: { type: "value" },
    yAxis: { type: "value", scale: true, valueFormat: short },
    series: [{ type: "scatter", name: "Norte", symbolSize: 20, data: y.map((v, i) => [i, v]) }],
    ...extra,
  });
  /** Las marcas del eje vertical de un dibujo en reposo: las cifras con coma o de los miles. */
  const ticks = (option: ChartOption, pattern: RegExp) =>
    [...drawFrames(theme, option, values("es")).rest.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)]
      .map(([, text = ""]) => text)
      .filter((text) => pattern.test(text));

  it.each([
    [[1.0751, 1.0949], /^1(,\d+)?$/],
    [[12.0012, 12.0088], /^12(,\d+)?$/],
  ])("las marcas de valores cercanos no se repiten: %j", (data, pattern) => {
    const drawn = ticks(points(data), pattern);
    expect(drawn.length).toBeGreaterThan(3);
    expect(new Set(drawn).size).toBe(drawn.length);
  });

  it("una línea sobre el eje lleva las cifras que el eje deja leer, y la puesta a mano, las suyas", () => {
    const series = points([12.0012, 12.0088]).series.map((s) => ({
      ...s,
      markLine: {
        data: [
          { name: "Meta", yAxis: 12.0035, valueIs: "entered" as const },
          { name: "Promedio", type: "average" as const },
        ],
      },
    }));
    const drawn = draw(points([12.0012, 12.0088], { series }));
    expect(drawn).toContain("Meta 12,0035");
    expect(drawn).toContain("Promedio 12,005");
  });

  it("el dato sigue corto en el aviso", () => {
    const drawn = draw(points([15189.660119047619, 17000.5]));
    expect([...drawn].some((t) => t.includes("15.189,66"))).toBe(true);
    expect([...drawn].filter((t) => /,\d{4,}/.test(t))).toEqual([]);
  });

  it("las puntas de una escala de color no salen iguales ni largas", () => {
    const scale = (min: number, max: number): ChartOption => ({
      xAxis: { type: "category", data: ["Uno", "Dos"] },
      yAxis: { type: "category", data: ["A"] },
      visualMap: { min, max, valueFormat: short },
      series: [
        {
          type: "heatmap",
          data: [
            [0, 0, min],
            [1, 0, max],
          ],
        },
      ],
    });
    const tight = draw(scale(12.0012, 12.0088));
    expect(tight).toContain("12,0012");
    expect(tight).toContain("12,0088");
    const wide = draw(scale(100.25, 15189.660119047619));
    expect(wide).toContain("15.190");
  });
});

describe("un gráfico escrito en español", () => {
  it("los ejes y las etiquetas usan sus separadores, no los de la librería", () => {
    const drawn = draw(bars());
    expect(drawn).toContain("10.000");
    expect(drawn).toContain("40.000");
    expect(drawn).toContain("12.345,5");
    expect([...drawn].filter((t) => /\d,\d{3}\b/.test(t))).toEqual([]);
  });

  it("en otra configuración regional, con los de esa", () => {
    const drawn = draw(bars(), "en");
    expect(drawn).toContain("10,000");
    expect(drawn).toContain("12,345.5");
  });

  it("la moneda declarada en el eje llega a sus marcas, a la etiqueta y al aviso", () => {
    const drawn = tidy(draw(bars({ yAxis: { type: "value", valueFormat: money } })));
    expect(drawn).toContain("10.000,00_€");
    expect(drawn).toContain("12.345,50_€");
  });

  it("la forma de la serie gana a la del eje en su etiqueta", () => {
    const series = bars().series.map((s) => ({
      ...s,
      valueFormat: { kind: "number", decimals: 2, compact: false },
    }));
    const drawn = draw(bars({ series }));
    expect(drawn).toContain("12.345,50");
    expect(drawn).toContain("10.000");
  });

  it("lo que señala el puntero se redondea: no salen las cifras del cursor", () => {
    const drawn = draw(bars());
    const long = loose(drawn).filter((t) => /,\d{3,}/.test(t));
    expect(long).toEqual([]);
    // El puntero horizontal dice un valor entre marcas, con a lo más dos decimales más.
    expect(drawn.size).toBeGreaterThan(draw(bars({ tooltip: undefined })).size);
  });

  it("una línea de valor fijo que sale de una cuenta se redondea como el puntero", () => {
    // El promedio de 1, 2 y 7: la marca no escribe sus dieciséis decimales.
    const average = (1 + 2 + 7) / 3;
    const drawn = draw({
      xAxis: { type: "value" },
      yAxis: { type: "value" },
      series: [
        {
          type: "scatter",
          data: [
            [1, 1],
            [2, 2],
            [7, 3],
          ],
          markLine: { data: [{ name: "Promedio", xAxis: average, valueIs: "computed" }] },
        },
      ],
    });
    expect(drawn).toContain("Promedio 3,33");
    expect([...drawn].filter((t) => /\d,\d{4,}/.test(t))).toEqual([]);
  });

  it("la parte de un rectángulo y de un tramo se escribe con un decimal, y lo que no es el todo no dice 100 %", () => {
    const tree = draw({
      series: [
        {
          type: "treemap",
          labelShows: "share",
          data: [
            { name: "Uno", value: 1 },
            { name: "Dos", value: 2 },
          ],
        },
      ],
    });
    expect(loose(tree)).toContain("33,3_%");
    expect(loose(tree)).toContain("66,7_%");
    const stacked = (data: [number, number]): ChartOption => ({
      xAxis: { type: "category", data: ["Uno"] },
      yAxis: { type: "value" },
      series: data.map((value, index) => ({
        type: "bar",
        name: `Serie ${index}`,
        stack: "s",
        labelShows: "share",
        label: shown,
        data: [value],
      })),
    });
    // 9.996 de 10.000 es 99,96 %: no se lee «100,0 %» al lado de un tramo que no es cero.
    const drawn = loose(draw(stacked([9996, 4])));
    expect(drawn).toContain("99,9_%");
    expect(drawn).toContain("0,0_%");
    expect(drawn).not.toContain("100,0_%");
  });

  it("la escala de un mapa de calor se escribe con la función y sin las cifras del cursor", () => {
    const drawn = draw({
      tooltip: { transitionDuration: 0 },
      grid: { bottom: 80 },
      xAxis: {
        type: "category",
        data: ["2026-03-05"],
        valueFormat: { kind: "date", dateStyle: "medium" },
      },
      yAxis: { type: "category", data: ["Mañana"] },
      visualMap: { min: 0, max: 1000000, orient: "horizontal", calculable: true },
      series: [{ type: "heatmap", label: shown, data: [[0, 0, 500000]] }],
    });
    expect(drawn).toContain("5 mar 2026");
    expect(drawn).toContain("500.000");
    expect(drawn).toContain("1.000.000");
    expect([...drawn].filter((t) => /,\d/.test(t))).toEqual([]);
  });

  it("una escala sin tiradores dice sus dos puntas, escritas con la forma de la columna", () => {
    const heatmap = (visualMap: Record<string, unknown>): ChartOption => ({
      xAxis: { type: "category", data: ["Tienda"] },
      yAxis: { type: "category", data: ["Norte"] },
      visualMap: { min: 12000, max: 1000000, orient: "horizontal", ...visualMap },
      series: [{ type: "heatmap", data: [[0, 0, 500000]] }],
    });
    const ends = draw(heatmap({}));
    expect(ends).toContain("12.000");
    expect(ends).toContain("1.000.000");
    const inMoney = [...draw(heatmap({ valueFormat: money }))];
    expect(inMoney.filter((t) => t.includes("12.000") && t.includes("€"))).toHaveLength(1);
    // Con tiradores las cifras son las de ellos: las puntas no van dos veces.
    const rest = drawFrames(theme, heatmap({ calculable: true }), values("es")).rest;
    expect(rest.match(/>12\.000</g)).toHaveLength(1);
  });

  it("lo que no se puede escribir dice su razón, en el eje y en el aviso", () => {
    const xAxis = {
      type: "category",
      data: ["2026-02-30", "2026-03-06"],
      valueFormat: { kind: "date", dateStyle: "medium" },
    };
    const drawn = draw(bars({ xAxis }));
    expect(drawn).toContain("Valor no válido");
    expect(drawn).toContain("6 mar 2026");
    expect([...drawn].filter((t) => /NaN|Invalid|2026-/.test(t))).toEqual([]);
  });
});

describe("un eje de tiempo", () => {
  const timed: ChartOption = {
    tooltip: { trigger: "axis", transitionDuration: 0 },
    xAxis: { type: "time" },
    yAxis: { type: "value" },
    series: [
      {
        type: "line",
        name: "Norte",
        data: [
          ["2026-03-05T12:00:00Z", 1],
          [Date.UTC(2026, 2, 6, 12), 2],
        ],
      },
    ],
  };

  it("escribe cada instante en la zona del espacio, en las marcas y en el aviso", () => {
    const drawn = draw(timed);
    expect(drawn).toContain("5/3/26, 17:30");
    expect(drawn).toContain("6/3/26, 17:30");
    expect([...drawn].filter((t) => t === "invalid")).toEqual([]);
    // Las marcas caen donde diga la hora del proceso, pero cada una dice la hora del espacio.
    const ticks = [...texts([drawFrames(theme, timed, values("es")).rest])].filter((t) =>
      t.includes("/"),
    );
    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks.filter((t) => !/^\d{1,2}\/3\/26, \d{1,2}:\d{2}$/.test(t))).toEqual([]);
  });
});

/** La librería lleva una línea al medio píxel, para que se dibuje nítida. */
const PIXEL = 1;
const gap = (drawn: number | undefined, at: number | undefined) =>
  Math.abs((drawn ?? Number.NaN) - (at ?? Number.NaN));

/** Una dispersión de tasas con sus líneas, en el formato de porcentaje de una columna. */
const rates = (points: [number, number][], markLine: Record<string, unknown>): ChartOption => ({
  xAxis: { type: "value", scale: true },
  yAxis: {
    type: "value",
    scale: true,
    valueFormat: { kind: "percent", decimals: null, compact: false },
  },
  series: [{ type: "scatter", data: points, markLine: { symbol: "none", ...markLine } }],
});

/**
 * Dónde se dibuja cada línea horizontal de referencia (su alto en el dibujo) y dónde quedaría un
 * valor sobre el eje vertical: lo que mira la prueba es la posición, no el texto.
 */
function drawnLines(option: ChartOption, at: readonly number[]) {
  const settings = { theme, option, values: values("es"), language: "es", motion: false } as const;
  const { chart } = openChart(null, settings, SVG_SURFACE);
  const svg = svgOf(chart);
  const heights = [...svg.matchAll(/<path\b[^>]*stroke-dasharray="[^"]+"[^>]*>/g)].flatMap(
    ([tag]) => {
      const d = /\bd="M\s*([-\d.]+)\s+([-\d.]+)\s*L\s*([-\d.]+)\s+([-\d.]+)/.exec(tag);
      return d && d[2] === d[4] ? [Number(d[2])] : [];
    },
  );
  const expected = at.map((value) => chart.convertToPixel({ yAxisIndex: 0 }, value));
  const label = texts([svg]);
  chart.dispose();
  return { heights, expected, label };
}

describe("una línea de referencia se dibuja en su valor exacto", () => {
  it("un promedio de tasas (1,2 %, 1,5 % y 1,9 %) va donde dice su etiqueta, no en la marca de 2 %", () => {
    const points: [number, number][] = [
      [1, 0.012],
      [2, 0.015],
      [3, 0.019],
    ];
    const average = (0.012 + 0.015 + 0.019) / 3;
    for (const markLine of [
      { data: [{ yAxis: average, valueIs: "computed" }] },
      { data: [{ type: "average", valueDim: "y" }] },
    ]) {
      const { heights, expected, label } = drawnLines(rates(points, markLine), [
        average,
        0.015,
        0.016,
      ]);
      const [exact = Number.NaN, below = Number.NaN, above = Number.NaN] = expected;
      expect(heights).toHaveLength(1);
      expect(gap(heights[0], exact)).toBeLessThanOrEqual(PIXEL);
      // Entre sus dos marcas vecinas (en el dibujo, lo de arriba tiene menos alto).
      expect(heights[0] ?? Number.NaN).toBeLessThan(below);
      expect(heights[0] ?? Number.NaN).toBeGreaterThan(above);
      expect(loose(label)).toContain("1,533_%");
    }
  });

  it("una línea en 0,0153 sobre un eje de 0,012 a 0,019 queda entre sus marcas vecinas", () => {
    const option: ChartOption = {
      ...rates(
        [
          [1, 0.012],
          [2, 0.019],
        ],
        { data: [{ yAxis: 0.0153, valueIs: "entered" }] },
      ),
      yAxis: { type: "value", min: 0.012, max: 0.019, interval: 0.001 },
    };
    const { heights, expected } = drawnLines(option, [0.0153, 0.015, 0.016]);
    const [exact = Number.NaN, below = Number.NaN, above = Number.NaN] = expected;
    expect(gap(heights[0], exact)).toBeLessThanOrEqual(PIXEL);
    expect(heights[0] ?? Number.NaN).toBeLessThan(below);
    expect(heights[0] ?? Number.NaN).toBeGreaterThan(above);
  });

  it("con tasas de 0,1 % a 0,2 % la línea se dibuja, y una a mano en 0,125 va en 0,125", () => {
    const points: [number, number][] = [
      [1, 0.001],
      [2, 0.0015],
      [3, 0.002],
    ];
    const average = 0.0015;
    const shown = drawnLines(rates(points, { data: [{ yAxis: average, valueIs: "computed" }] }), [
      average,
    ]);
    expect(shown.heights).toHaveLength(1);
    expect(gap(shown.heights[0], shown.expected[0] ?? Number.NaN)).toBeLessThanOrEqual(PIXEL);
    const byHand: ChartOption = {
      xAxis: { type: "value" },
      yAxis: { type: "value", min: 0.1, max: 0.2 },
      series: [
        {
          type: "scatter",
          data: [
            [1, 0.1],
            [2, 0.2],
          ],
          markLine: { symbol: "none", data: [{ name: "Meta", yAxis: 0.125, valueIs: "entered" }] },
        },
      ],
    };
    const hand = drawnLines(byHand, [0.125]);
    expect(gap(hand.heights[0], hand.expected[0] ?? Number.NaN)).toBeLessThanOrEqual(PIXEL);
    expect(hand.label).toContain("Meta 0,125");
  });

  it("un valor corto puesto a mano se escribe entero también en el eje vertical; la cola de una cuenta, redondeada", () => {
    const byHand = draw({
      xAxis: { type: "value" },
      yAxis: { type: "value" },
      series: [
        {
          type: "scatter",
          data: [
            [1, 1],
            [2, 2],
            [7, 3],
          ],
          markLine: {
            data: [
              { name: "Meta", yAxis: 2.125, valueIs: "entered" },
              { name: "Promedio", yAxis: 2 / 3 + 1, valueIs: "computed" },
            ],
          },
        },
      ],
    });
    expect(byHand).toContain("Meta 2,125");
    // Las marcas van de 1 en 1: dos decimales más que ellas.
    expect(byHand).toContain("Promedio 1,67");
    expect([...byHand].filter((t) => /\d,\d{4,}/.test(t))).toEqual([]);
  });

  it("lo que decide cómo se escribe es lo que declara la marca, no el largo del valor", () => {
    // El mismo número, puesto por una persona y salido de una cuenta.
    const said = (valueIs: "entered" | "computed") =>
      draw({
        xAxis: { type: "value" },
        yAxis: { type: "value" },
        series: [
          {
            type: "scatter",
            data: [
              [1, 1],
              [2, 2],
              [7, 3],
            ],
            markLine: { data: [{ name: "Meta", yAxis: 1.234567, valueIs }] },
          },
        ],
      });
    expect(said("entered")).toContain("Meta 1,234567");
    // Las marcas van de 1 en 1: dos decimales más que ellas, como el puntero.
    expect(said("computed")).toContain("Meta 1,23");
    expect(said("computed")).not.toContain("Meta 1,234567");
  });
});
