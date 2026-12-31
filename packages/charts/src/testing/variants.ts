/**
 * Switches that write no style and make pieces be painted that the samples do not turn on, each
 * with its own default colors.
 */
import type { ChartOption, ChartSeriesType } from "../option";
import { FIXTURES } from "./fixtures";

type Series = ChartOption["series"][number];

function variant(
  type: ChartSeriesType,
  extra: Record<string, unknown>,
  series: Partial<Series> = {},
): ChartOption {
  const base = FIXTURES[type];
  return { ...base, ...extra, series: base.series.map((s) => ({ ...s, ...series })) };
}

const shown = { show: true };
const axis = {
  type: "value",
  minorTick: shown,
  minorSplitLine: shown,
  splitArea: shown,
};
const select = { selectedMode: "multiple" };
const DAY = 86_400_000;

const days = ["Uno", "Dos", "Tres", "Cuatro", "Cinco"];
const cartesian = {
  tooltip: { trigger: "axis", transitionDuration: 0 },
  xAxis: { type: "category", data: days },
  yAxis: { type: "value" },
};

/** What an option declares and the layer draws, and the marks on a series (ADR 0194). */
export const DECLARED = {
  marks: {
    ...cartesian,
    series: [
      {
        type: "line",
        name: "Norte",
        data: [3, 5, 2, 8, 6],
        markLine: {
          data: [
            { name: "Meta", yAxis: 7, valueIs: "entered" },
            { name: "Cambio", xAxis: "Tres", valueIs: "entered" },
            { type: "average" },
            { name: "Mediana", type: "median" },
          ],
        },
        markArea: {
          data: [
            [{ name: "Feria", xAxis: "Dos" }, { xAxis: "Tres" }],
            [{ name: "Rango sano", yAxis: 2 }, { yAxis: 4 }],
          ],
        },
        markPoint: { data: [{ name: "Récord", coord: ["Cuatro", 8] }, { type: "min" }] },
      },
    ],
  },
  quadrants: {
    tooltip: { trigger: "item", transitionDuration: 0 },
    xAxis: { type: "value" },
    yAxis: { type: "value" },
    series: [
      {
        type: "scatter",
        name: "Norte",
        data: [
          [1, 10],
          [2, 40],
          [3, 20],
        ],
        markLine: {
          data: [
            { xAxis: 2, valueIs: "computed" },
            { yAxis: 25, valueIs: "entered" },
          ],
        },
        markArea: {
          filled: false,
          label: { position: "insideTopLeft" },
          data: [[{ name: "Estrellas", coord: [2, 25] }, { coord: [3, 40] }]],
        },
      },
    ],
  },
  projection: {
    ...cartesian,
    legend: {},
    series: [
      { type: "line", name: "Norte", data: [3, 5, 2, null, null] },
      { type: "line", name: "Norte", projected: true, data: [null, null, 2, 8, 6] },
      { type: "line", name: "Sur", data: [1, 4, 6, 3, 2] },
    ],
  },
  waterfall: {
    ...cartesian,
    series: [
      { type: "bar", stack: "puente", spacer: true, data: [0, 123, 150, 140, 0] },
      { type: "bar", name: "Norte", stack: "puente", data: [123, 27, 15, 25, 165] },
    ],
  },
  nested: {
    ...FIXTURES.treemap,
    series: FIXTURES.treemap.series.map((s) => ({
      ...s,
      upperLabel: { show: true },
      breadcrumb: { show: false },
      roam: false,
      nodeClick: false,
    })),
  },
  /**
   * The same tree, with the share of the total in the label of each rectangle (ADR 0204). Costa is
   * 60 of 200 (0.3) and 60 of its group (0.6): only the root gives what is asked.
   */
  shares: {
    ...FIXTURES.treemap,
    series: [
      {
        type: "treemap",
        name: "Reparto",
        labelShows: "share",
        // Shares written short: the fake formatter writes the whole number, and a long one does not
        // fit in the rectangle (the library cuts it).
        data: [
          {
            name: "Norte",
            value: 100,
            children: [
              { name: "Costa", value: 60 },
              { name: "Sierra", value: 40 },
            ],
          },
          { name: "Sur", value: 60 },
          { name: "Este", value: 40 },
        ],
      },
    ],
  },
  /**
   * Bars at 100 %: the datum is the value and the layer draws the share of the stack (ADR 0204).
   * Each bar has another whole (120 and 50), so a share calculated against the total of the series
   * or of all bars does not give the same.
   */
  shareStack: {
    tooltip: { trigger: "axis" },
    xAxis: { type: "category", data: ["Enero", "Febrero"] },
    // Without a percentage format on the axis, so its marks are not confused with the shares.
    yAxis: { type: "value", min: 0, max: 1 },
    series: [
      {
        type: "bar",
        name: "Web",
        stack: "total",
        shareStack: true,
        labelShows: "share",
        label: { show: true, position: "inside" },
        data: [30, 10],
      },
      {
        type: "bar",
        name: "Tienda",
        stack: "total",
        shareStack: true,
        labelShows: "share",
        label: { show: true, position: "inside" },
        data: [90, 40],
      },
    ],
  },
} as const satisfies Record<string, ChartOption>;

export const VARIANTS: ReadonlyArray<readonly [string, ChartOption]> = [
  ["líneas de referencia, bandas y anotaciones", DECLARED.marks],
  ["cuadrantes con su nombre", DECLARED.quadrants],
  ["una proyección", DECLARED.projection],
  ["una cascada con su base", DECLARED.waterfall],
  ["un árbol de rectángulos de dos niveles", DECLARED.nested],
  ["un árbol que dice la parte del total", DECLARED.shares],
  ["barras al 100 % que dicen su parte", DECLARED.shareStack],
  ["flujos con sus vecinos enfocados", variant("sankey", {}, { emphasis: { focus: "adjacency" } })],
  // Review: with symbols, the radar highlight still comes from the theme.
  ["un radar con sus valores", variant("radar", {}, { symbol: "circle", label: { show: true } })],
  ["barras elegidas", variant("bar", {}, select)],
  ["una línea elegida", variant("line", {}, select)],
  ["puntos elegidos", variant("scatter", {}, select)],
  ["porciones elegidas", variant("pie", {}, select)],
  ["etapas elegidas", variant("funnel", {}, select)],
  ["celdas elegidas", variant("heatmap", {}, select)],
  ["barras con fondo", variant("bar", {}, { showBackground: true })],
  [
    "etiquetas dentro de las barras",
    variant("bar", {}, { label: { show: true, position: "inside" } }),
  ],
  ["una torta sin datos", variant("pie", {}, { data: [] })],
  ["botones de la leyenda", variant("bar", { legend: { selector: true } })],
  ["marco de la grilla", variant("line", { grid: { show: true } })],
  ["divisiones menores y franjas", variant("scatter", { xAxis: axis, yAxis: axis })],
  ["etiqueta al final de la línea", variant("line", {}, { endLabel: shown })],
  [
    "manija del puntero",
    variant("line", {
      xAxis: {
        type: "category",
        data: ["Uno", "Dos", "Tres", "Cuatro", "Cinco"],
        axisPointer: { show: true, value: "Dos", handle: shown },
      },
    }),
  ],
  [
    "bars under a goal that goes over all of them",
    {
      ...cartesian,
      series: [
        {
          type: "bar",
          name: "North",
          data: [3, 5, 4, 6, 2],
          pieces: { against: [9, 40, 9, 9, null], kind: "goal", bad: true },
        },
      ],
    },
  ],
  [
    "un eje de tiempo",
    {
      tooltip: { trigger: "axis", transitionDuration: 0 },
      xAxis: { type: "time" },
      yAxis: { type: "value" },
      series: [{ type: "line", name: "Norte", data: [0, 40, 400].map((d, i) => [d * DAY, i]) }],
    },
  ],
];
