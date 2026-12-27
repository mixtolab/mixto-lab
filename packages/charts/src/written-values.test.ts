/**
 * Todo número y toda fecha de un gráfico los escribe la función de formato (ADR 0164). Se mira lo
 * dibujado, en reposo, resaltado, con el aviso y con el cursor encima, más el resumen para lector
 * de pantalla: lo que la librería escribiera por su cuenta aparece sin la marca del formateador.
 */
import { chartTheme, factoryTheme } from "@mixto/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { CHART_SERIES_TYPES, type ChartOption } from "./option";
import { drawFrames, SVG_SURFACE, svgOf, withTooltip } from "./testing/draw";
import { FIXTURES } from "./testing/fixtures";
import { MARKED, withoutMarked } from "./testing/marked-values";
import { VARIANTS } from "./testing/variants";

let restore: () => void;
beforeAll(() => {
  restore = withTooltip();
});
afterAll(() => restore());

const theme = chartTheme(factoryTheme, "light");

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };

/** Los textos de un dibujo vectorial, uno por pieza. */
function texts(svg: string): string[] {
  return [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map(([, inner = ""]) =>
    inner.replace(/<[^>]*>/g, "").replace(/&(#?\w+);/g, (all, name) => ENTITIES[name] ?? all),
  );
}

function drawnTexts(option: ChartOption): Set<string> {
  const frames = drawFrames(theme, option);
  const all = [
    frames.rest,
    ...frames.highlighted,
    ...frames.tooltip,
    ...frames.selected,
    ...frames.hovered,
  ];
  return new Set(all.flatMap(texts));
}

/** El resumen que la librería pone en la caja. En Node no hay caja: se le da una de mentira. */
function spoken(option: ChartOption): string {
  const settings = { theme, option, values: MARKED, language: "es", motion: false } as const;
  const { chart } = openChart(null, settings, SVG_SURFACE);
  let label = "";
  const surface = chart.getZr() as unknown as { dom?: unknown };
  surface.dom = {
    setAttribute: (name: string, value: string) => {
      if (name === "aria-label") label = value;
    },
  };
  chart.setTheme({});
  svgOf(chart);
  surface.dom = undefined;
  chart.dispose();
  return label;
}

const NAMES = new Set(["Norte", "Sur", "Este", "Oeste", "Centro", "Costa", "Sierra"]);
const shown = { show: true };
const MONEY = { kind: "currency", decimals: null, compact: false } as const;

/** Cifras grandes y con decimales en cada lugar donde un gráfico puede escribirlas. */
const NUMBERS: ReadonlyArray<readonly [string, ChartOption]> = [
  ...CHART_SERIES_TYPES.map((type) => [`la muestra de ${type}`, FIXTURES[type]] as const),
  ...VARIANTS,
  [
    "líneas grandes con etiquetas y puntero en cruz",
    {
      tooltip: { trigger: "axis", transitionDuration: 0, axisPointer: { type: "cross" } },
      xAxis: { type: "category", data: ["Uno", "Dos"] },
      yAxis: { type: "value" },
      series: [
        { type: "line", name: "Norte", label: shown, endLabel: shown, data: [1234567.5, 7654321] },
      ],
    },
  ],
  [
    "barras horizontales",
    {
      tooltip: { trigger: "item", transitionDuration: 0 },
      xAxis: { type: "value" },
      yAxis: { type: "category", data: ["Uno", "Dos"] },
      series: [{ type: "bar", name: "Norte", label: shown, data: [1234567.5, { value: 7654321 }] }],
    },
  ],
  [
    "puntos con dos ejes numéricos y puntero",
    {
      tooltip: { trigger: "item", transitionDuration: 0 },
      xAxis: { type: "value", axisPointer: { show: true, value: 1500.123456, snap: false } },
      yAxis: { type: "value", valueFormat: MONEY },
      series: [
        {
          type: "scatter",
          name: "Norte",
          symbolSize: 20,
          label: shown,
          data: [
            [1000.5, 20000.25],
            [2000.5, 40000.75],
          ],
        },
      ],
    },
  ],
  [
    "un eje de tiempo con puntero",
    {
      tooltip: { trigger: "axis", transitionDuration: 0 },
      xAxis: { type: "time" },
      yAxis: { type: "value" },
      series: [
        {
          type: "line",
          name: "Norte",
          label: shown,
          data: [
            ["2026-03-05T12:00:00Z", 1500],
            ["2026-03-06T12:00:00Z", 2500],
          ],
        },
      ],
    },
  ],
  [
    "filas de un conjunto de datos",
    {
      tooltip: { trigger: "axis", transitionDuration: 0 },
      dataset: { source: [{ periodo: "Uno", monto: 1234567.5 }] },
      xAxis: { type: "category" },
      yAxis: { type: "value" },
      series: [{ type: "bar", name: "Norte", label: shown, encode: { x: "periodo", y: "monto" } }],
    },
  ],
];

describe.each(NUMBERS)("%s", (_, option) => {
  it("no dibuja ninguna cifra que no haya escrito el formateador", () => {
    const own = [...drawnTexts(option)].filter((text) => /\d/.test(withoutMarked(text)));
    expect(own).toEqual([]);
  });

  it("tampoco la dice en el resumen para lector de pantalla", () => {
    const label = spoken(option);
    expect(label).not.toBe("");
    // El resumen de fábrica cuenta las series y numera las que no tienen nombre.
    const values = withoutMarked(label).replace(/\d+ (series|elementos)|serie \d+/g, "");
    expect(values.split(/[.:]/).slice(1).join(" ")).not.toMatch(/\d/);
  });
});

describe("dónde llega la forma declarada", () => {
  const option: ChartOption = {
    tooltip: { trigger: "axis", transitionDuration: 0, axisPointer: { type: "cross" } },
    xAxis: {
      type: "category",
      data: ["2026-03-05", "2026-03-06"],
      valueFormat: { kind: "date", dateStyle: "medium" },
    },
    yAxis: { type: "value", valueFormat: MONEY },
    series: [{ type: "bar", name: "Norte", label: shown, data: [1234.5, 5000] }],
  };

  it("al eje de categoría, a las marcas, a la etiqueta, al aviso y al puntero", () => {
    const drawn = drawnTexts(option);
    for (const text of [
      "‹date 2026-03-05›",
      "‹currency 0›",
      "‹currency 1234.5›",
      "‹currency 5000›",
    ]) {
      expect(drawn).toContain(text);
    }
    expect(
      [...drawn].filter((text) => !NAMES.has(text) && /2026-03/.test(withoutMarked(text))),
    ).toEqual([]);
  });

  it("al nombre de la categoría en el aviso de un dato", () => {
    const drawn = drawnTexts({ ...option, tooltip: { transitionDuration: 0 } });
    expect(drawn).toContain("‹date 2026-03-06›");
    expect([...drawn].filter((text) => /2026-03/.test(withoutMarked(text)))).toEqual([]);
  });

  it("al resumen, también el nombre de la categoría", () => {
    // Entre dato y dato va un punto y coma: la coma es el decimal de muchos idiomas.
    expect(spoken(option)).toMatch(/‹currency 1234.5›; /);
    expect(spoken(option)).toContain("‹date 2026-03-05›");
    expect(spoken(option)).toContain("‹currency 1234.5›");
  });

  it("lo que no se puede escribir dice su razón", () => {
    const broken: ChartOption = {
      xAxis: { type: "category", data: ["Uno", "Dos"] },
      yAxis: { type: "value" },
      series: [{ type: "bar", label: shown, data: [Number.POSITIVE_INFINITY, 3] }],
    };
    const values = {
      ...MARKED,
      format: {
        ...MARKED.format,
        of: () => () => ({ ok: false, reason: "infinite" }) as const,
      },
    };
    const drawn = texts(drawFrames(theme, broken, values).rest);
    expect(drawn).toContain("‹infinite›");
    expect(drawn.filter((text) => text === "" || /NaN|Infinity|∞/.test(text))).toEqual([]);
  });
});
