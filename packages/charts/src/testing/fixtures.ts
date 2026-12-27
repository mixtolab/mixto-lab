/** Un gráfico por cada tipo de serie de la capa, con datos inventados y sin ningún estilo. */
import type { ChartOption, ChartSeriesType } from "../option";

const days = ["Uno", "Dos", "Tres", "Cuatro", "Cinco"];
const axisTooltip = { trigger: "axis", transitionDuration: 0 };
const itemTooltip = { trigger: "item", transitionDuration: 0 };
const category = { type: "category", name: "Día", data: days };
const value = { type: "value", name: "Cantidad" };
const names = ["Norte", "Sur", "Este", "Oeste", "Centro", "Costa", "Sierra"];
const items = [100, 80, 60, 40, 20].map((n, i) => ({ name: days[i], value: n }));

export const FIXTURES: Readonly<Record<ChartSeriesType, ChartOption>> = {
  line: {
    legend: { selected: { Sur: false } },
    tooltip: { ...axisTooltip, axisPointer: { type: "cross" } },
    dataZoom: [{ type: "inside" }],
    xAxis: category,
    yAxis: value,
    series: [
      { type: "line", name: "Norte", areaStyle: {}, data: [3, 5, 2, 8, 6] },
      { type: "line", name: "Sur", data: [1, 4, 6, 3, 2] },
    ],
  },
  bar: {
    legend: {},
    tooltip: { ...axisTooltip, axisPointer: { type: "shadow" } },
    xAxis: category,
    yAxis: value,
    // Siete series: la paleta categórica tiene seis y vuelve a empezar.
    series: names.map((name, i) => ({
      type: "bar",
      name,
      label: { show: i === 0, position: "top" },
      data: [3, 5, 2, 8, 6],
    })),
  },
  scatter: {
    tooltip: itemTooltip,
    xAxis: { type: "value" },
    yAxis: { type: "log" },
    series: [
      {
        type: "scatter",
        name: "Norte",
        symbolSize: 20,
        data: [
          [1, 10],
          [2, 100],
          [3, 40],
        ],
      },
    ],
  },
  pie: {
    legend: {},
    tooltip: itemTooltip,
    series: [{ type: "pie", name: "Reparto", radius: ["30%", "60%"], data: items }],
  },
  funnel: {
    tooltip: itemTooltip,
    series: [
      { type: "funnel", name: "Etapas", label: { show: true, position: "right" }, data: items },
    ],
  },
  heatmap: {
    tooltip: itemTooltip,
    grid: { bottom: 80 },
    xAxis: { type: "category", data: days },
    yAxis: { type: "category", data: ["Mañana"] },
    // Cinco valores, uno en cada paso de la paleta secuencial.
    visualMap: { min: 0, max: 100, orient: "horizontal", calculable: true },
    series: [
      {
        type: "heatmap",
        name: "Carga",
        label: { show: true },
        data: [0, 25, 50, 75, 100].map((n, x) => [x, 0, n]),
      },
    ],
  },
  boxplot: {
    tooltip: itemTooltip,
    xAxis: category,
    yAxis: value,
    series: [
      {
        type: "boxplot",
        name: "Norte",
        dimensions: ["Día", "Mínimo", "Primer cuartil", "Mediana", "Tercer cuartil", "Máximo"],
        // Mínimo, primer cuartil, mediana, tercer cuartil y máximo de cada día.
        data: days.map((_, i) => [1 + i, 3 + i, 5 + i, 8 + i, 11 + i]),
      },
    ],
  },
  radar: {
    legend: {},
    tooltip: itemTooltip,
    radar: { indicator: days.map((name) => ({ name, max: 10 })) },
    series: [
      {
        type: "radar",
        name: "Zonas",
        data: [
          { name: "Norte", value: [3, 5, 2, 8, 6] },
          { name: "Sur", value: [1, 4, 6, 3, 2] },
        ],
      },
    ],
  },
  treemap: {
    tooltip: itemTooltip,
    series: [
      {
        type: "treemap",
        name: "Reparto",
        data: [
          {
            name: "Norte",
            value: 100,
            children: [
              { name: "Costa", value: 60 },
              { name: "Sierra", value: 40 },
            ],
          },
          { name: "Sur", value: 80 },
          { name: "Este", value: 40 },
        ],
      },
    ],
  },
  sankey: {
    tooltip: itemTooltip,
    series: [
      {
        type: "sankey",
        name: "Flujo",
        data: ["Uno", "Dos", "Tres", "Cuatro"].map((name) => ({ name })),
        links: [
          { source: "Uno", target: "Tres", value: 60 },
          { source: "Dos", target: "Tres", value: 40 },
          { source: "Tres", target: "Cuatro", value: 100 },
        ],
      },
    ],
  },
  tree: {
    tooltip: itemTooltip,
    series: [
      {
        type: "tree",
        name: "Impulsores",
        label: { position: "top" },
        data: [
          {
            name: "Total",
            value: 100,
            children: [
              { name: "Norte", value: 60, children: [{ name: "Costa", value: 60 }] },
              { name: "Sur", value: 40 },
            ],
          },
        ],
      },
    ],
  },
};
