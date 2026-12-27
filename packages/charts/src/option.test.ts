import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { chartTheme, factoryTheme } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { openChart } from "./chart";
import {
  CHART_SERIES_TYPES,
  type ChartOption,
  ChartOptionError,
  checkChartOption,
  drawableOption,
} from "./option";
import { SVG_SURFACE } from "./testing/draw";
import { FIXTURES } from "./testing/fixtures";
import { MARKED } from "./testing/marked-values";

// El color de las muestras sale del tema: es una entrada que la capa rechaza, no algo que se pinte.
const ink = factoryTheme.light.danger;
const base: ChartOption = { series: [{ type: "bar", data: [1, 2] }] };

/** Cada forma en que un gráfico podría escribir un color, una letra o un tamaño. */
const STYLED: Array<[string, Record<string, unknown>, string]> = [
  ["la paleta", { color: [ink] }, "color"],
  ["el fondo", { backgroundColor: ink }, "backgroundColor"],
  ["el texto de todo", { textStyle: { fontSize: 30 } }, "textStyle"],
  [
    "la letra de un eje",
    { yAxis: { axisLabel: { fontFamily: "serif" } } },
    "yAxis.axisLabel.fontFamily",
  ],
  [
    "el tamaño de una etiqueta",
    { xAxis: { axisLabel: { fontSize: 9 } } },
    "xAxis.axisLabel.fontSize",
  ],
  ["una serie", { series: [{ type: "bar", itemStyle: { color: ink } }] }, "series[0].itemStyle"],
  [
    "un dato",
    { series: [{ type: "bar", data: [{ value: 1, itemStyle: {} }] }] },
    "series[0].data[0].itemStyle",
  ],
  [
    "un resaltado",
    { series: [{ type: "bar", emphasis: { itemStyle: { color: ink } } }] },
    "series[0].emphasis.itemStyle",
  ],
  [
    "un área con color",
    { series: [{ type: "line", areaStyle: { color: ink } }] },
    "series[0].areaStyle",
  ],
  ["el aviso", { tooltip: { backgroundColor: ink } }, "tooltip.backgroundColor"],
  ["el aviso en HTML", { tooltip: { renderMode: "html" } }, "tooltip.renderMode"],
  ["un aviso con CSS propio", { tooltip: { extraCssText: "a:b" } }, "tooltip.extraCssText"],
  [
    "el aviso de una serie",
    { series: [{ type: "bar", tooltip: { borderColor: ink } }] },
    "series[0].tooltip.borderColor",
  ],
  ["los colores de la escala", { visualMap: { inRange: { opacity: 1 } } }, "visualMap.inRange"],
  [
    "partes con letra propia",
    { series: [{ type: "bar", label: { rich: {} } }] },
    "series[0].label.rich",
  ],
  [
    "un trazo",
    { series: [{ type: "bar", markerShape: { stroke: ink } }] },
    "series[0].markerShape.stroke",
  ],
  ["un símbolo hueco", { series: [{ type: "line", symbol: "emptyCircle" }] }, "series[0].symbol"],
  [
    "un icono hueco de leyenda",
    { legend: { icon: "none", itemSymbol: "emptyRect" } },
    "legend.itemSymbol",
  ],
  // Revisión: los extremos de una línea de referencia van en lista, y un símbolo de
  // imagen trae los colores que quiera.
  [
    "un extremo hueco de una línea de referencia",
    { series: [{ type: "line", markLine: { symbol: ["none", "emptyCircle"], data: [] } }] },
    "series[0].markLine.symbol",
  ],
  ["el icono hueco de la leyenda", { legend: { icon: "emptyCircle" } }, "legend.icon"],
  [
    "una anotación con imagen",
    {
      series: [
        { type: "line", markPoint: { symbol: "image://data:image/png;base64,AAAA", data: [] } },
      ],
    },
    "series[0].markPoint.symbol",
  ],
  [
    "un nodo con imagen",
    { series: [{ type: "tree", data: [{ name: "Uno", symbol: "image://./uno.png" }] }] },
    "series[0].data[0].symbol",
  ],
  [
    "un extremo con imagen",
    { series: [{ type: "line", markLine: { symbol: ["image://./x.png", "none"], data: [] } }] },
    "series[0].markLine.symbol",
  ],
  ["un icono de leyenda con imagen", { legend: { icon: "image://./x.png" } }, "legend.icon"],
  [
    "un símbolo que elige una función",
    { series: [{ type: "line", symbol: () => "emptyCircle" }] },
    "series[0].symbol",
  ],
  [
    "un color colgado de un símbolo",
    { series: [{ type: "line", symbol: { itemStyle: { color: "#ff0000" } } }] },
    "series[0].symbol.itemStyle",
  ],
  ["otra forma de entregar opciones", { baseOption: {} }, "baseOption"],
  ["un aviso en lista", { tooltip: [] }, "tooltip"],
  ["un tipo sin registrar", { series: [{ type: "gauge" }] }, "series[0].type"],
];

const write = () => "x";

/**
 * Cada lugar de los tipos que expone la capa donde la librería deja decidir cómo se escribe un
 * valor, con función o con plantilla de texto.
 */
const HANDWRITTEN: Array<[Record<string, unknown>, string]> = [
  [{ xAxis: { axisLabel: { formatter: write } } }, "xAxis.axisLabel.formatter"],
  [{ yAxis: [{ axisLabel: { formatter: "{value} kg" } }] }, "yAxis[0].axisLabel.formatter"],
  [
    { xAxis: { axisPointer: { label: { formatter: write } } } },
    "xAxis.axisPointer.label.formatter",
  ],
  [{ axisPointer: { label: { formatter: "{value}" } } }, "axisPointer.label.formatter"],
  [
    { tooltip: { axisPointer: { label: { formatter: write } } } },
    "tooltip.axisPointer.label.formatter",
  ],
  [{ tooltip: { formatter: "{b}: {c}" } }, "tooltip.formatter"],
  [{ tooltip: { valueFormatter: write } }, "tooltip.valueFormatter"],
  [
    { series: [{ type: "bar", tooltip: { valueFormatter: write } }] },
    "series[0].tooltip.valueFormatter",
  ],
  [{ series: [{ type: "bar", label: { formatter: "{c}" } }] }, "series[0].label.formatter"],
  [
    { series: [{ type: "bar", data: [{ value: 1, label: { formatter: write } }] }] },
    "series[0].data[0].label.formatter",
  ],
  [{ series: [{ type: "line", endLabel: { formatter: write } }] }, "series[0].endLabel.formatter"],
  [
    { series: [{ type: "bar", emphasis: { label: { formatter: write } } }] },
    "series[0].emphasis.label.formatter",
  ],
  [{ legend: { formatter: "{name}" } }, "legend.formatter"],
  [{ legend: { pageFormatter: "{current}" } }, "legend.pageFormatter"],
  [{ visualMap: { formatter: write } }, "visualMap.formatter"],
  [{ dataZoom: [{ type: "inside", labelFormatter: write }] }, "dataZoom[0].labelFormatter"],
  [{ series: [{ type: "bar", itemNameFormatter: "{value}" }] }, "series[0].itemNameFormatter"],
  [{ tooltip: { formatterParams: {} } }, "tooltip.formatterParams"],
  [{ axisPointer: { label: { precision: 2 } } }, "axisPointer.label.precision"],
  [{ visualMap: { precision: 2 } }, "visualMap.precision"],
  [{ dataZoom: [{ labelPrecision: 2 }] }, "dataZoom[0].labelPrecision"],
  [{ series: [{ type: "pie", percentPrecision: 1 }] }, "series[0].percentPrecision"],
  [{ useUTC: true }, "useUTC"],
];

const NUMBER = { kind: "number", decimals: null, compact: false };

/** Formas que no son una forma de la función única, o que están donde no se declara nada. */
const BAD_DECLARATIONS: Array<[Record<string, unknown>, string]> = [
  [{ tooltip: { valueFormat: NUMBER } }, "tooltip.valueFormat"],
  [{ series: [{ type: "bar", data: [{ valueFormat: NUMBER }] }] }, "series[0].data[0].valueFormat"],
  [{ yAxis: { valueFormat: "number" } }, "yAxis.valueFormat"],
  [{ yAxis: { valueFormat: { kind: "money" } } }, "yAxis.valueFormat"],
  [{ yAxis: { valueFormat: { ...NUMBER, decimals: 11 } } }, "yAxis.valueFormat.decimals"],
  [{ yAxis: { valueFormat: { kind: "number" } } }, "yAxis.valueFormat.decimals"],
  [{ yAxis: { valueFormat: { ...NUMBER, color: "x" } } }, "yAxis.valueFormat.color"],
  [{ yAxis: { valueFormat: { ...NUMBER, formatter: write } } }, "yAxis.valueFormat.formatter"],
  [
    { xAxis: { valueFormat: { kind: "datetime", dateStyle: "weekday", timeStyle: "short" } } },
    "xAxis.valueFormat.dateStyle",
  ],
  [
    { visualMap: { valueFormat: { kind: "duration", unit: "years" } } },
    "visualMap.valueFormat.unit",
  ],
];

const point = (x: unknown) => ({ type: "line", data: [[x, 1]] });
const timed = (series: unknown, extra: Record<string, unknown> = {}) => ({
  xAxis: { type: "time" },
  yAxis: { type: "value" },
  series: [series],
  ...extra,
});

/** Lo que en un eje de tiempo se podría leer corrido según la máquina. */
const AMBIGUOUS_TIMES: Array<[string, Record<string, unknown>, string]> = [
  ["una fecha sin hora", timed(point("2026-03-05")), "series[0].data[0][0]"],
  ["una hora sin zona", timed(point("2026-03-05T12:00:00")), "series[0].data[0][0]"],
  ["una diferencia con minutos", timed(point("2026-03-05T12:00:00+05:30")), "series[0].data[0][0]"],
  [
    "una fecha sin hora en un dato con nombre",
    timed({ type: "line", data: [{ value: ["2026-03-05", 1] }] }),
    "series[0].data[0][0]",
  ],
  ["un punto sin su par", timed({ type: "line", data: [3] }), "series[0].data[0]"],
  [
    "un mínimo sin zona",
    timed(point(0), { xAxis: { type: "time", min: "2026-03-01" } }),
    "xAxis.min",
  ],
  [
    "el comienzo del zoom sin zona",
    timed(point(0), { dataZoom: [{ type: "inside", startValue: "2026-03-01" }] }),
    "dataZoom[0].startValue",
  ],
  ["un conjunto de datos", timed({ type: "line" }, { dataset: { source: [] } }), "dataset"],
  ["columnas elegidas", timed({ type: "line", encode: { x: 0 } }), "series[0].encode"],
  [
    "una forma sin hora",
    timed(point(0), { xAxis: { type: "time", valueFormat: { kind: "date", dateStyle: "short" } } }),
    "xAxis.valueFormat.kind",
  ],
];

describe("cómo se escriben los valores", () => {
  it.each(HANDWRITTEN)("una opción con %j se rechaza", (extra, path) => {
    const option = { ...base, ...extra } as ChartOption;
    expect(() => checkChartOption(option)).toThrow(`chart option ${path}: `);
  });

  it("cada clave de los tipos de la librería que decide cómo se escribe tiene su caso", () => {
    const root = dirname(createRequire(import.meta.url).resolve("echarts/package.json"));
    const declared = new Set<string>();
    for (const file of readdirSync(join(root, "types/src"), {
      recursive: true,
      encoding: "utf8",
    })) {
      if (!file.endsWith(".d.ts")) continue;
      const text = readFileSync(join(root, "types/src", file), "utf8");
      for (const [, key = ""] of text.matchAll(/^\s+(\w*(?:[Ff]ormatter|[Pp]recision)\w*)\??:/gm)) {
        declared.add(key);
      }
    }
    // Estas son de adentro de la librería (la escala de un eje y el dibujo): no son opciones.
    for (const internal of ["intervalPrecision", "valuePrecision", "formatterParamsExtra"]) {
      declared.delete(internal);
    }
    const tried = new Set(HANDWRITTEN.map(([, path]) => path.split(".").at(-1)));
    tried.add("valueFormatter");
    expect([...declared].filter((key) => !tried.has(key)).sort()).toEqual([]);
    expect(declared.size).toBeGreaterThan(5);
  });

  it.each(BAD_DECLARATIONS)("una declaración como %j se rechaza", (extra, path) => {
    const option = { ...base, ...extra } as ChartOption;
    expect(() => checkChartOption(option)).toThrow(ChartOptionError);
    expect(() => checkChartOption(option)).toThrow(`chart option ${path}: `);
  });

  it("admite una forma en cada eje, serie y escala, también la de fecha", () => {
    const date = { kind: "date", dateStyle: "medium" };
    const option = {
      xAxis: { type: "category", data: [], valueFormat: date },
      yAxis: [{ type: "value", valueFormat: { ...NUMBER, signed: true, short: true } }],
      visualMap: { valueFormat: NUMBER },
      series: [{ type: "bar", valueFormat: { kind: "duration", unit: "hours" } }],
    } as ChartOption;
    expect(() => checkChartOption(option)).not.toThrow();
    expect(drawableOption(option, true, MARKED).series).not.toHaveProperty("0.valueFormat");
  });

  it.each(AMBIGUOUS_TIMES)("un eje de tiempo no acepta %s", (_, option, path) => {
    expect(() => checkChartOption(option as ChartOption)).toThrow(`chart option ${path}: `);
  });

  it("un eje de tiempo acepta milisegundos, fechas y textos en Z, y los huecos", () => {
    const series = {
      type: "line",
      data: [[0, 1], [new Date(0), 2], ["2026-03-05T12:00:00.5Z", 3], ["-", 4], null],
    };
    expect(() => checkChartOption(timed(series) as ChartOption)).not.toThrow();
  });
});

describe("la opción de un gráfico", () => {
  it.each(STYLED)("se rechaza si escribe %s", (_, extra, path) => {
    const option = { ...base, ...extra } as ChartOption;
    expect(() => checkChartOption(option)).toThrow(ChartOptionError);
    expect(() => checkChartOption(option)).toThrow(`chart option ${path}: `);
  });

  it("no se dibuja al crear el gráfico ni al cambiar sus datos", () => {
    const styled = { ...base, color: [ink] } as ChartOption;
    const settings = {
      theme: chartTheme(factoryTheme, "light"),
      language: "en",
      motion: false,
      values: MARKED,
    } as const;
    expect(() => openChart(null, { ...settings, option: styled }, SVG_SURFACE)).toThrow(
      ChartOptionError,
    );
    const { handle } = openChart(null, { ...settings, option: FIXTURES.pie }, SVG_SURFACE);
    expect(() => handle.setOption(styled)).toThrow(ChartOptionError);
    handle.dispose();
  });

  it.each(CHART_SERIES_TYPES)("la muestra de %s pasa", (type) => {
    expect(() => checkChartOption(FIXTURES[type])).not.toThrow();
  });

  it("no mira las filas de un conjunto de datos, que se llaman como quiera la fuente", () => {
    const option = { ...base, dataset: { source: [{ color: 1, fontCount: 2 }] } } as ChartOption;
    expect(() => checkChartOption(option)).not.toThrow();
    const many = { ...base, dataset: [{ source: [{ style: 1 }] }] } as ChartOption;
    expect(() => checkChartOption(many)).not.toThrow();
  });

  // En la leyenda, las claves de `selected` son los nombres de las series: son datos.
  it.each(["Fontanería", "Colorado", "Lifestyle", "fill", "Estilo style"])(
    "admite una serie llamada %s en la leyenda",
    (name) => {
      const one = { ...base, legend: { selected: { [name]: false } } } as ChartOption;
      expect(() => checkChartOption(one)).not.toThrow();
      const many = { ...base, legend: [{ selected: { [name]: true } }] } as ChartOption;
      expect(() => checkChartOption(many)).not.toThrow();
    },
  );

  it("admite decir cómo se reparte la paleta", () => {
    expect(() => checkChartOption({ series: [{ type: "bar", colorBy: "data" }] })).not.toThrow();
  });

  it("admite elegir una figura que se pinta con el tema, también en lista o apagarla", () => {
    const line = {
      type: "line" as const,
      showSymbol: false,
      symbol: "path://M0 0L1 1Z",
      markLine: { symbol: ["none", "arrow"], data: [{ type: "average" }] },
      markPoint: { symbol: "pin", data: [{ type: "max" }] },
    };
    expect(() => checkChartOption({ legend: { icon: "roundRect" }, series: [line] })).not.toThrow();
  });

  it("corta una opción que se contiene a sí misma", () => {
    const loop: Record<string, unknown> = {};
    loop.again = loop;
    expect(() => checkChartOption({ ...base, extra: loop } as ChartOption)).toThrow("too deep");
  });

  it("dibuja el aviso como texto y apaga la animación si se pide menos movimiento", () => {
    const withTooltip = { ...base, tooltip: { trigger: "axis" } };
    expect(drawableOption(withTooltip, true, MARKED).tooltip).toEqual({
      trigger: "axis",
      renderMode: "richText",
      // El clic en una categoría elige la que el aviso ubicó en ese clic (ADR 0205).
      triggerOn: "mousemove|click",
    });
    expect(drawableOption(withTooltip, true, MARKED)).not.toHaveProperty("animation");
    expect(drawableOption(base, false, MARKED).animation).toBe(false);
    expect(drawableOption(base, false, MARKED)).not.toHaveProperty("tooltip");
  });
});
