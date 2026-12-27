/**
 * Lo que una opción declara y la capa dibuja (ADR 0194): la proyección punteada, la base de una
 * cascada, la banda sin relleno y las etiquetas de las marcas. Se mira el dibujo y el resumen para
 * lector de pantalla, no la opción que arma la capa.
 */
import { chartTheme } from "@mixto/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { toHex } from "./color";
import { type ChartOption, ChartOptionError, checkChartOption, drawableOption } from "./option";
import { absurdTheme } from "./testing/absurd-theme";
import { painted, rgbOf, SVG_SURFACE, svgOf, withTooltip } from "./testing/draw";
import { FIXTURES } from "./testing/fixtures";
import { MARKED } from "./testing/marked-values";
import { DECLARED } from "./testing/variants";

let restore: () => void;
beforeAll(() => {
  restore = withTooltip();
});
afterAll(() => restore());

type Dict = Record<string, unknown>;
const theme = chartTheme(absurdTheme(), "light");
const rgb = (color: string) => String(rgbOf(toHex(color)));

function draw(option: ChartOption): { svg: string; spoken: string } {
  const settings = { theme, option, values: MARKED, language: "es", motion: false } as const;
  const { chart } = openChart(null, settings, SVG_SURFACE);
  let spoken = "";
  const surface = chart.getZr() as unknown as { dom?: unknown };
  const svg = svgOf(chart);
  surface.dom = {
    setAttribute: (name: string, value: string) => {
      if (name === "aria-label") spoken = value;
    },
  };
  // El resumen se escribe al dibujar con una caja puesta: se dibuja otra vez, ya con ella.
  chart.setTheme({});
  svgOf(chart);
  surface.dom = undefined;
  chart.dispose();
  return { svg, spoken };
}

/** Los textos dibujados, sin las etiquetas de marcado. */
const texts = (svg: string) =>
  [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map(([, inner = ""]) =>
    inner.replace(/<[^>]*>/g, ""),
  );

/** Los trazos punteados del dibujo, con su color. */
const dashed = (svg: string) =>
  [...svg.matchAll(/<path\b[^>]*stroke-dasharray="[^"]+"[^>]*>/g)].map(
    ([tag]) => rgbOf(/ stroke="([^"]*)"/.exec(tag)?.[1] ?? "") ?? "",
  );

const rejects = (option: ChartOption, path: string) => {
  let found: unknown;
  try {
    checkChartOption(option);
  } catch (error) {
    found = error;
  }
  expect(found).toBeInstanceOf(ChartOptionError);
  expect((found as ChartOptionError).path).toBe(path);
};

const line = (extra: Record<string, unknown>): ChartOption => ({
  xAxis: { type: "category", data: ["Uno", "Dos"] },
  yAxis: { type: "value" },
  series: [{ type: "line", name: "Norte", data: [1, 2], ...extra }],
});

describe("una proyección", () => {
  it("va punteada y con el color de la serie que continúa", () => {
    const { svg } = draw(DECLARED.projection);
    // Norte es la primera serie: su proyección lleva el primer color de la paleta, no el segundo.
    expect(dashed(svg)).toEqual([rgb(theme.categorical[0] ?? "")]);
  });

  it("sin declararla, la misma serie va con trazo continuo", () => {
    const solid = {
      ...DECLARED.projection,
      series: DECLARED.projection.series.map(({ type, name, data }) => ({ type, name, data })),
    };
    expect(dashed(draw(solid).svg)).toEqual([]);
  });

  it("solo una línea puede serlo", () => {
    rejects(
      { ...FIXTURES.bar, series: [{ type: "bar", projected: true, data: [1] }] },
      "series[0].projected",
    );
    rejects(line({ projected: "sí" }), "series[0].projected");
    rejects({ ...line({}), xAxis: { type: "category", projected: true } }, "xAxis.projected");
  });

  it("una opción no puede escribir el trazo por su cuenta", () => {
    rejects(line({ lineStyle: { type: "dashed" } }), "series[0].lineStyle");
  });
});

describe("el período de comparación", () => {
  const compared: ChartOption = {
    xAxis: { type: "category", data: ["Uno", "Dos", "Tres"] },
    yAxis: { type: "value" },
    series: [
      { type: "line", name: "Norte", data: [1, 2, 3] },
      { type: "line", name: "Norte antes", compared: true, data: [2, 1, 2] },
      { type: "line", name: "Sur", data: [3, 4, 5] },
    ],
  };

  it("lleva el color de la serie de antes, apagado, y no gasta un color de la paleta", () => {
    const { svg } = draw(compared);
    const strokes = [...svg.matchAll(/<path\b[^>]*\bstroke="([^"]+)"[^>]*>/g)].map(
      ([tag, stroke]) => ({
        stroke: String(rgbOf(stroke ?? "")),
        faded: tag.includes('stroke-opacity="0.45"'),
      }),
    );
    const [first, second] = theme.categorical.map((color) => rgb(color));
    expect(strokes.filter((one) => one.faded).map((one) => one.stroke)).toEqual([first]);
    expect(strokes.map((one) => one.stroke)).toContain(second);
  });

  it("solo una línea que no es una proyección puede serlo", () => {
    rejects(
      { ...FIXTURES.bar, series: [{ type: "bar", compared: true, data: [1] }] },
      "series[0].compared",
    );
    rejects(line({ compared: true, projected: true }), "series[0].compared");
    rejects(line({ compared: "sí" }), "series[0].compared");
  });
});

describe("la base de una cascada", () => {
  const { svg, spoken } = draw(DECLARED.waterfall);

  it("no se pinta: las barras son solo las de la serie que sostiene", () => {
    const bars = [...svg.matchAll(/<path\b[^>]*ecmeta_series_index="(\d)"[^>]*>/g)];
    const seen = (index: string) =>
      bars.filter(([tag, series]) => series === index && !/fill-opacity="0"/.test(tag)).length;
    expect(seen("1")).toBe(5);
    expect(seen("0")).toBe(0);
  });

  it("levanta a la serie que sostiene: la segunda barra no empieza en el piso", () => {
    // La punta redondeada cambia por dónde parte el trazo: el pie de cada barra es su y más baja.
    const bottoms = [...svg.matchAll(/<path d="([^"]*)"[^>]*ecmeta_series_index="1"/g)].map(
      ([, path]) =>
        Math.max(...[...(path ?? "").matchAll(/L\S+ ([\d.]+)/g)].map(([, y]) => Number(y))),
    );
    const floor = Math.max(...bottoms);
    expect(bottoms[0]).toBe(floor);
    expect(bottoms[1]).toBeLessThan(floor);
  });

  it("el resumen para lector de pantalla no la cuenta ni dice sus valores", () => {
    expect(spoken).toContain("‹number 27›");
    expect(spoken).not.toContain("‹number 150›");
    expect(spoken).not.toMatch(/2 series/);
  });

  it("después del resumen, la librería vuelve a ver todas las series", () => {
    const settings = { theme, values: MARKED, language: "es", motion: false } as const;
    const { chart, handle } = openChart(
      null,
      { ...settings, option: DECLARED.waterfall },
      SVG_SURFACE,
    );
    svgOf(chart);
    const model = (chart as unknown as { getModel(): { getSeriesCount(): number } }).getModel();
    expect(model.getSeriesCount()).toBe(2);
    expect(Object.hasOwn(model, "eachSeries")).toBe(false);
    handle.dispose();
  });

  it("no sale en el aviso del eje", () => {
    const settings = { theme, values: MARKED, language: "es", motion: false } as const;
    const { chart, handle } = openChart(
      null,
      { ...settings, option: DECLARED.waterfall },
      SVG_SURFACE,
    );
    chart.dispatchAction({ type: "showTip", seriesIndex: 1, dataIndex: 1 });
    const shown = texts(svgOf(chart)).join(" ");
    expect(shown).toContain("‹number 27›");
    expect(shown).not.toContain("‹number 123›");
    handle.dispose();
  });

  it("solo unas barras apiladas y sin nombre pueden serlo", () => {
    const bars = (series: Record<string, unknown>): ChartOption => ({
      ...FIXTURES.bar,
      series: [{ type: "bar", data: [1], ...series }],
    });
    rejects(bars({ spacer: true }), "series[0].spacer");
    rejects(bars({ spacer: true, stack: "a", name: "Base" }), "series[0].name");
    rejects(line({ spacer: true, stack: "a", name: undefined }), "series[0].spacer");
    expect(() => checkChartOption(bars({ spacer: true, stack: "a" }))).not.toThrow();
  });
});

describe("las marcas sobre una serie", () => {
  it("escriben su nombre y su valor con la forma del eje o de la serie", () => {
    const money = { kind: "currency", decimals: null, compact: false } as const;
    const option = {
      ...DECLARED.marks,
      yAxis: { type: "value", valueFormat: money },
    };
    const drawn = texts(draw(option).svg);
    expect(drawn).toContain("Meta ‹currency 7›");
    expect(drawn).toContain("Cambio Tres");
    expect(drawn).toContain("‹currency 4.8›");
    expect(drawn).toContain("Mediana ‹currency 5›");
    expect(drawn).toContain("Feria");
    expect(drawn).toContain("Rango sano");
    expect(drawn).toContain("Récord");
    expect(drawn).toContain("‹currency 2›");
  });

  it("van en los colores de los ejes, no en el de la serie", () => {
    const { svg } = draw(DECLARED.marks);
    // Cuatro líneas de referencia, punteadas y en el color de las etiquetas de los ejes.
    expect(dashed(svg)).toEqual(Array.from({ length: 4 }, () => rgb(theme.axisLabel)));
    // Dos anotaciones: un punto del color del texto, con borde del fondo.
    const points = [...svg.matchAll(/<path\b[^>]*>/g)].filter(
      ([tag]) =>
        rgbOf(/ fill="([^"]*)"/.exec(tag)?.[1] ?? "none") === rgb(theme.text) &&
        rgbOf(/ stroke="([^"]*)"/.exec(tag)?.[1] ?? "none") === rgb(theme.background),
    );
    expect(points).toHaveLength(2);
  });

  it("un cálculo sobre el eje horizontal de una dispersión va con la forma de ese eje", () => {
    const money = { kind: "currency", decimals: null, compact: false } as const;
    const option = {
      ...DECLARED.quadrants,
      xAxis: { type: "value", valueFormat: money },
      series: DECLARED.quadrants.series.map((s) => ({
        ...s,
        markLine: {
          data: [
            { name: "Centro", type: "median", valueDim: "x" },
            { name: "Medio", type: "median" },
          ],
        },
      })),
    };
    // Con nombre: la cifra sola también está en las marcas de los ejes.
    const drawn = texts(draw(option).svg);
    expect(drawn).toContain("Centro ‹currency 2›");
    expect(drawn).toContain("Medio ‹number 20›");
  });

  it("una banda sin relleno deja solo su nombre", () => {
    const { svg } = draw(DECLARED.quadrants);
    expect(texts(svg)).toContain("Estrellas");
    const filledOption = {
      ...DECLARED.quadrants,
      series: DECLARED.quadrants.series.map((s) => ({
        ...s,
        markArea: { ...s.markArea, filled: true },
      })),
    };
    const band = rgb(theme.grid);
    // La grilla también va en ese color, pero como trazo: se mira el relleno.
    const fills = (drawing: string) =>
      [...drawing.matchAll(/<(?:path|polygon)\b[^>]*>/g)].filter(
        ([tag]) =>
          rgbOf(/ fill="([^"]*)"/.exec(tag)?.[1] ?? "none") === band &&
          !/fill-opacity="0"/.test(tag),
      ).length;
    expect(fills(draw(filledOption).svg)).toBe(1);
    expect(fills(svg)).toBe(0);
  });

  it("no responden al cursor ni abren aviso", () => {
    const [series] = drawableOption(DECLARED.marks, false, MARKED).series as Record<
      string,
      { silent?: boolean; tooltip?: { show?: boolean } }
    >[];
    for (const kind of ["markLine", "markArea", "markPoint"]) {
      expect(series?.[kind]?.silent).toBe(true);
      expect(series?.[kind]?.tooltip?.show).toBe(false);
    }
  });

  it("no traen estilo", () => {
    rejects(
      line({ markLine: { lineStyle: { type: "solid" }, data: [{ yAxis: 1 }] } }),
      "series[0].markLine.lineStyle",
    );
    rejects(line({ markArea: { filled: "no", data: [] } }), "series[0].markArea.filled");
    rejects(line({ markLine: { filled: false, data: [] } }), "series[0].markLine.filled");
  });

  it("un valor fijo dice si lo puso una persona o sale de una cuenta, y sin eso no pasa", () => {
    for (const kind of ["markLine", "markPoint"]) {
      rejects(line({ [kind]: { data: [{ yAxis: 7 }] } }), `series[0].${kind}.data[0].valueIs`);
      rejects(
        line({ [kind]: { data: [{ type: "max" }, { xAxis: "Dos" }] } }),
        `series[0].${kind}.data[1].valueIs`,
      );
      // Lo que calcula la librería ya es una cuenta: no dice otra cosa.
      rejects(
        line({ [kind]: { data: [{ type: "average", valueIs: "entered" }] } }),
        `series[0].${kind}.data[0].valueIs`,
      );
      rejects(
        line({ [kind]: { data: [{ yAxis: 7, valueIs: "typed" }] } }),
        `series[0].${kind}.data[0].valueIs`,
      );
      // Un punto sobre un dato no escribe un valor: tampoco hay qué declarar.
      rejects(
        line({ [kind]: { data: [{ coord: ["Uno", 4], valueIs: "computed" }] } }),
        `series[0].${kind}.data[0].valueIs`,
      );
    }
    rejects(line({ valueIs: "entered" }), "series[0].valueIs");
    rejects(
      line({ markArea: { data: [[{ yAxis: 2, valueIs: "entered" }, { yAxis: 4 }]] } }),
      "series[0].markArea.data[0][0].valueIs",
    );
    expect(() =>
      checkChartOption(line({ markLine: { data: [{ yAxis: 7, valueIs: "computed" }] } })),
    ).not.toThrow();
  });

  it("la declaración no llega a la librería", () => {
    const [series] = drawableOption(DECLARED.marks, false, MARKED).series as Record<
      string,
      { data?: unknown[] }
    >[];
    const items = [...(series?.markLine?.data ?? []), ...(series?.markPoint?.data ?? [])];
    expect(items.length).toBeGreaterThan(0);
    expect(items.filter((item) => JSON.stringify(item).includes("valueIs"))).toEqual([]);
  });
});

describe("los módulos de las tareas 14 y 15", () => {
  it("un sankey pinta cada nodo con un color de la paleta, en orden", () => {
    const { svg } = draw(FIXTURES.sankey);
    const seen = painted(svg).colors;
    for (const color of theme.categorical.slice(0, 4)) expect(seen).toContain(rgb(color));
  });

  it("un radar lleva la etiqueta de cada valor si pide un símbolo, y sin él la etiqueta no pasa", () => {
    const radar = { ...FIXTURES.radar.series[0], type: "radar" as const };
    const labeled = (extra: Record<string, unknown>): ChartOption => ({
      ...FIXTURES.radar,
      series: [{ ...radar, ...extra }],
    });
    // Revisión: el radar no admitía símbolos, y sin símbolo la librería no dibuja la
    // etiqueta de ningún valor. Sus valores solo se leían con el cursor encima.
    const shown = texts(draw(labeled({ symbol: "circle", label: { show: true } })).svg);
    // Cada valor, escrito con la forma de la serie como toda etiqueta de la capa.
    for (const value of [3, 5, 2, 8, 6]) expect(shown).toContain(`‹number ${value}›`);
    expect(shown.filter((text) => /^\d+$/.test(text))).toEqual([]);
    rejects(labeled({ label: { show: true } }), "series[0].label");
    rejects(
      labeled({ symbol: "none", emphasis: { label: { show: true } } }),
      "series[0].emphasis.label",
    );
    // Una figura hueca trae su relleno fijo, también en un radar.
    rejects(labeled({ symbol: "emptyCircle" }), "series[0].symbol");
  });

  it("una caja nombra sus cinco valores", () => {
    const { dimensions: _names, ...unnamed } = FIXTURES.boxplot.series[0] as Record<
      string,
      unknown
    >;
    rejects(
      { ...FIXTURES.boxplot, series: [{ ...unnamed, type: "boxplot" }] },
      "series[0].dimensions",
    );
  });

  it("una caja dice en su aviso los nombres que trae la opción", () => {
    const settings = { theme, values: MARKED, language: "es", motion: false } as const;
    const { chart, handle } = openChart(
      null,
      { ...settings, option: FIXTURES.boxplot },
      SVG_SURFACE,
    );
    chart.dispatchAction({ type: "showTip", seriesIndex: 0, dataIndex: 0 });
    const shown = texts(svgOf(chart));
    expect(shown).toContain("Primer cuartil");
    expect(shown).toContain("‹number 3›");
    expect(shown.filter((text) => /^(min|Q1|median|Q3|max)$/.test(text))).toEqual([]);
    handle.dispose();
  });

  it("un árbol de rectángulos escribe el nombre y el valor de cada hoja, y el nombre del grupo", () => {
    const drawn = texts(draw(DECLARED.nested).svg).join("|");
    expect(drawn).toContain("Sur");
    expect(drawn).toContain("‹number 80›");
    expect(drawn).toContain("‹number 60›");
    expect(drawn).toContain("Norte");
    expect(drawn).not.toContain("‹number 100›");
  });

  it("un árbol de rectángulos dice la parte del total si lo declara, y el aviso sigue con el valor", () => {
    const settings = { theme, values: MARKED, language: "es", motion: false } as const;
    const { chart, handle } = openChart(
      null,
      { ...settings, option: DECLARED.shares },
      SVG_SURFACE,
    );
    const rest = texts(svgOf(chart));
    // Todas contra la raíz, que suma 200: Costa es 0,3 aunque en su grupo sea 0,6. Las de 0,2
    // no caben enteras en su rectángulo (la librería las corta), pero tampoco dicen 0,4.
    const parts = rest.filter((text) => text.includes("‹percent"));
    expect(parts).toHaveLength(4);
    expect(parts.filter((text) => text === "‹percent 0.3›")).toHaveLength(2);
    expect(parts.join("|")).not.toMatch(/0\.6|0\.4/);
    expect(rest.join("|")).not.toContain("‹number");
    chart.dispatchAction({ type: "showTip", seriesIndex: 0, name: "Sur" });
    expect(texts(svgOf(chart)).join("|")).toContain("‹number 60›");
    handle.dispose();
  });

  it("unas barras al 100 % dibujan la parte de su pila, la dicen en la etiqueta y el aviso dice el valor", () => {
    const settings = { theme, values: MARKED, language: "es", motion: false } as const;
    const { chart, handle } = openChart(
      null,
      { ...settings, option: DECLARED.shareStack },
      SVG_SURFACE,
    );
    // Enero suma 120 y febrero 50: cada tramo es parte de su barra, no de su serie ni del todo.
    const parts = texts(svgOf(chart))
      .filter((text) => text.includes("‹percent 0."))
      .sort();
    expect(parts).toEqual(["‹percent 0.25›", "‹percent 0.2›", "‹percent 0.75›", "‹percent 0.8›"]);
    chart.dispatchAction({ type: "showTip", seriesIndex: 0, dataIndex: 1 });
    const tip = texts(svgOf(chart)).join("|");
    expect(tip).toContain("‹number 10›");
    expect(tip).toContain("‹number 40›");
    handle.dispose();
    // Lo dibujado es la parte: cada barra llega al 100 %.
    const drawn = drawableOption(DECLARED.shareStack, false, MARKED).series as Dict[];
    expect(drawn.map((s) => s.data)).toEqual([
      [0.25, 0.2],
      [0.75, 0.8],
    ]);
  });

  it("una pila en partes acepta un dato con su fila y la conserva al cambiar el valor por su parte", () => {
    const [web, shop] = DECLARED.shareStack.series;
    const withRows: ChartOption = {
      ...DECLARED.shareStack,
      series: [
        {
          ...web,
          data: [
            { value: 10, row: 0 },
            { value: 20, row: 2 },
          ],
        },
        { ...shop, data: [{ value: 30, row: 1 }, null] },
      ],
    };
    expect(() => checkChartOption(withRows)).not.toThrow();
    const drawn = drawableOption(withRows, false, MARKED).series as Dict[];
    expect(drawn.map((s) => s.data)).toEqual([
      [
        { value: 0.25, row: 0 },
        { value: 1, row: 2 },
      ],
      [{ value: 0.75, row: 1 }, null],
    ]);
  });

  it("las declaraciones de la etiqueta y de la pila no le llegan a la librería", () => {
    for (const option of [DECLARED.shares, DECLARED.shareStack]) {
      const drawn = drawableOption(option, false, MARKED).series as Dict[];
      for (const series of drawn) {
        expect(series).not.toHaveProperty("labelShows");
        expect(series).not.toHaveProperty("shareStack");
      }
    }
  });

  it("un árbol de rectángulos dice solo el nombre si lo declara", () => {
    const named = {
      ...FIXTURES.treemap,
      series: FIXTURES.treemap.series.map((s) => ({ ...s, labelShows: "name" })),
    };
    const drawn = texts(draw(named).svg);
    expect(drawn).toContain("Sur");
    expect(drawn.filter((text) => text.includes("‹"))).toEqual([]);
  });

  it("lo que dice una etiqueta es una de tres cosas, y cada módulo acepta las suyas", () => {
    const tiles = (labelShows: unknown): ChartOption => ({
      ...FIXTURES.treemap,
      series: FIXTURES.treemap.series.map((s) => ({ ...s, labelShows })),
    });
    rejects(tiles("both"), "series[0].labelShows");
    rejects(tiles(true), "series[0].labelShows");
    rejects({ series: [{ type: "pie", labelShows: "share", data: [1] }] }, "series[0].labelShows");
    rejects({ ...FIXTURES.treemap, labelShows: "share" }, "labelShows");
    // Una barra es parte de su pila: sin pila no hay de qué. Y no dice solo su nombre.
    rejects({ series: [{ type: "bar", labelShows: "share", data: [1] }] }, "series[0].labelShows");
    rejects(
      { series: [{ type: "bar", stack: "s", labelShows: "name", data: [1] }] },
      "series[0].labelShows",
    );
    // Un texto o un negativo no es parte de un todo.
    rejects(
      {
        series: [
          {
            type: "treemap",
            labelShows: "share",
            data: [{ name: "a", value: 1, children: [{ name: "b", value: "60" }] }],
          },
        ],
      },
      "series[0].data[0].children[0].value",
    );
    rejects(
      { series: [{ type: "bar", stack: "s", labelShows: "share", data: [1, -2] }] },
      "series[0].data[1]",
    );
    expect(() => checkChartOption(tiles("share"))).not.toThrow();
    expect(() => checkChartOption(DECLARED.shareStack)).not.toThrow();
  });

  it("una pila en partes la declaran todas sus series, con números que se reparten", () => {
    const [web, shop] = DECLARED.shareStack.series;
    const withSeries = (...series: ChartOption["series"]): ChartOption => ({
      ...DECLARED.shareStack,
      series,
    });
    rejects(withSeries(web, { ...shop, shareStack: false }), "series[1].shareStack");
    rejects(withSeries({ ...web, stack: undefined, labelShows: "value" }), "series[0].shareStack");
    rejects(withSeries({ ...web, data: [{ value: -3, row: 0 }] }, shop), "series[0].data[0]");
    rejects(withSeries({ ...web, data: [{ value: "3" }] }, shop), "series[0].data[0]");
    rejects(withSeries({ ...web, data: [-1, 2] }, shop), "series[0].data[0]");
    rejects(withSeries({ ...web, shareStack: "yes" }, shop), "series[0].shareStack");
  });

  it("un árbol escribe el nombre y el valor de cada nodo", () => {
    expect(texts(draw(FIXTURES.tree).svg)).toContain("Sur  ‹number 40›");
  });

  it("sin movimiento, ninguna serie se anima, tampoco la que lo trae encendido de fábrica", () => {
    const still = drawableOption(FIXTURES.treemap, false, MARKED);
    expect(still.animation).toBe(false);
    expect((still.series as { animation?: boolean }[]).map((s) => s.animation)).toEqual([false]);
    const moving = drawableOption(FIXTURES.treemap, true, MARKED);
    expect((moving.series as { animation?: boolean }[]).map((s) => s.animation)).toEqual([
      undefined,
    ]);
  });
});

describe("las pilas que dicen partes (revisión del contrato, segunda vuelta)", () => {
  const stacked = (...series: ChartOption["series"]): ChartOption => ({
    xAxis: { type: "category", data: ["Uno", "Dos"] },
    yAxis: { type: "value" },
    series,
  });
  const share = { type: "bar", stack: "s", labelShows: "share", label: { show: true } } as const;

  it("se revisa la pila entera: una compañera que no se reparte no deja un 100 % falso", () => {
    const one = { ...share, name: "Uno", data: [10, 10] };
    const other = { type: "bar", stack: "s", name: "Otra" } as const;
    rejects(stacked(one, { ...other, data: [["Uno", 30]] }), "series[1].data[0]");
    rejects(stacked(one, { ...other, data: ["30", 30] }), "series[1].data[0]");
    // Lo negativo no compone el todo: no se acepta en una pila que dice partes.
    rejects(stacked(one, { ...other, data: [-30, 30] }), "series[1].data[0]");
    expect(() => checkChartOption(stacked(one, { ...other, data: [30, 30] }))).not.toThrow();
    // Sin nadie que diga partes, la pila acepta lo que la librería dibuja.
    expect(() => checkChartOption(stacked({ ...other, data: [-30, "4"] }))).not.toThrow();
  });

  it("una base (`spacer`) no compone el todo de sus tramos", () => {
    const base = { type: "bar", stack: "s", spacer: true, data: [30, 30] } as const;
    const parts = texts(
      draw(
        stacked(
          base,
          { ...share, name: "A", data: [10, 10] },
          { ...share, name: "B", data: [30, 30] },
        ),
      ).svg,
    ).filter((text) => text.startsWith("‹percent"));
    expect(new Set(parts)).toEqual(new Set(["‹percent 0.25›", "‹percent 0.75›"]));
  });

  it("con el todo en cero la etiqueta no dice el valor donde va la parte", () => {
    // Sin las cifras del eje, que también dicen «0».
    const zero = texts(
      draw({
        ...stacked({ ...share, name: "A", data: [0, 10] }, { ...share, name: "B", data: [0, 30] }),
        yAxis: { type: "value", axisLabel: { show: false } },
      }).svg,
    );
    expect(zero).toContain("‹percent 0.25›");
    expect(zero).not.toContain("‹number 0›");
    // En un árbol un todo en cero no deja ningún rectángulo que dibujar: ahí no hay qué probar.
  });

  it("una pila en partes escribe el valor con la forma de su serie o como número, nunca con la del eje", () => {
    const percentAxis = {
      ...DECLARED.shareStack,
      yAxis: {
        type: "value",
        min: 0,
        max: 1,
        valueFormat: { kind: "percent", decimals: null, compact: false },
      },
    } as const satisfies ChartOption;
    const valued: ChartOption = {
      ...percentAxis,
      series: DECLARED.shareStack.series.map((s) => ({ ...s, labelShows: "value" })),
    };
    const { svg, spoken } = draw(valued);
    const drawn = texts(svg);
    // La etiqueta «valor» dice el valor, no la parte dibujada, y no con la forma del eje.
    expect(drawn).toContain("‹number 30›");
    expect(drawn).toContain("‹number 90›");
    expect(drawn.join("|")).not.toMatch(/‹percent (30|90)›|‹number 0\.25›/);
    // El resumen para lector de pantalla dice el valor, no la parte.
    expect(spoken).toContain("‹number 30›");
    expect(spoken).not.toMatch(/‹percent|‹number 0\.\d/);
    // Una marca que calcula la librería saldría de las partes: no se acepta.
    const [web, shop] = DECLARED.shareStack.series;
    const { labelShows: _web, ...webAlone } = web;
    const { labelShows: _shop, ...shopAlone } = shop;
    rejects(
      {
        ...DECLARED.shareStack,
        series: [{ ...web, markLine: { data: [{ type: "average" }] } }, shop],
      },
      "series[0].markLine.data[0].type",
    );
    // `shareStack` revisa su pila sin que nadie diga `labelShows`.
    rejects(
      {
        ...DECLARED.shareStack,
        series: [{ ...webAlone, data: [{ value: "3" }] }, shopAlone],
      },
      "series[0].data[0]",
    );
  });

  it("con el gráfico acercado, el resumen de una pila en partes dice los valores de su categoría", () => {
    const months = ["Ene", "Feb", "Mar", "Abr"];
    const [web, shop] = DECLARED.shareStack.series;
    const zoomed: ChartOption = {
      ...DECLARED.shareStack,
      dataZoom: [{ type: "inside", startValue: 2, endValue: 3 }],
      xAxis: { type: "category", data: months },
      series: [
        { ...web, data: [10, 20, 30, 40] },
        { ...shop, data: [1, 2, 3, 4] },
      ],
    };
    const { spoken } = draw(zoomed);
    expect(spoken).toContain("‹number 30›");
    expect(spoken).toContain("‹number 40›");
    expect(spoken).not.toContain("‹number 10›");
    expect(spoken).not.toContain("‹number 20›");
  });
});

describe("las puntas de una escala continua", () => {
  const heat = (visualMap: Record<string, unknown>): ChartOption => ({
    xAxis: { type: "category", data: ["Tienda"] },
    yAxis: { type: "category", data: ["Norte"] },
    visualMap: { min: 0, max: 100, ...visualMap },
    series: [{ type: "heatmap", data: [[0, 0, 50]] }],
  });

  it("la primera es la alta, que la librería pone arriba o a la derecha", () => {
    const bound = drawableOption(heat({}), false, MARKED).visualMap as Dict;
    expect(bound.text).toEqual(["‹number 100›", "‹number 0›"]);
  });

  it("no pisan el texto que la escala trae", () => {
    const own = drawableOption(heat({ text: ["Alto", "Bajo"] }), false, MARKED).visualMap as Dict;
    expect(own.text).toEqual(["Alto", "Bajo"]);
  });
});
