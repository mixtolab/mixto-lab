/**
 * El clic en un punto (ADR 0205): entrega la fila que la opción declaró en el dato y el lugar de
 * su serie, o la categoría que muestra el aviso por eje. Se toca el dibujo como lo toca una
 * persona: se mueve el cursor y se aprieta y se suelta en el mismo lugar.
 */
import { chartTheme, factoryTheme } from "@mixto/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChart } from "./chart";
import type { init } from "./lib";
import {
  type ChartOption,
  ChartOptionError,
  checkChartOption,
  drawableOption,
  TOOLTIP_TRIGGER,
} from "./option";
import { type ChartPick, pointPick } from "./pick";
import { SVG_SURFACE, withTooltip } from "./testing/draw";
import { FIXTURES } from "./testing/fixtures";
import { MARKED } from "./testing/marked-values";
import { VARIANTS } from "./testing/variants";

let restore: () => void;
beforeAll(() => {
  restore = withTooltip();
});
afterAll(() => restore());

type Chart = ReturnType<typeof init>;

interface Model {
  getSeriesByIndex(index: number): {
    getData(): {
      getItemLayout(at: number): { x: number; y: number; width: number; height: number };
    };
  };
}

interface Pointer {
  dispatch(name: string, event: object): void;
}

function open(option: ChartOption, listen = true) {
  const picks: ChartPick[] = [];
  const settings = {
    theme: chartTheme(factoryTheme, "light"),
    option,
    values: MARKED,
    language: "es",
    motion: false,
    ...(listen ? { onPick: (pick: ChartPick) => picks.push(pick) } : {}),
  } as const;
  const { chart, handle } = openChart(null, settings, SVG_SURFACE);
  return { chart, handle, picks };
}

/** Los oyentes que el gráfico sumó con `on`: los de la capa, no los de la librería. */
function listened(chart: Chart): string[] {
  const handlers = (chart as unknown as { _$handlers?: Record<string, unknown[]> })._$handlers;
  return Object.entries(handlers ?? {})
    .filter(([, list]) => list.length > 0)
    .map(([name]) => name);
}

/** El cursor llega y se va sin apretar. */
function hover(chart: Chart, [zrX, zrY]: readonly number[]) {
  const pointer = chart.getZr().handler as unknown as Pointer;
  pointer.dispatch("mousemove", { zrX, zrY, preventDefault() {}, stopPropagation() {} });
}

/**
 * El cursor llega, aprieta y suelta en el mismo punto: un clic, o un toque en el teléfono. Se
 * espera a que termine el clic: la categoría se entrega cuando se sabe que no cayó sobre un punto.
 */
async function tap(chart: Chart, [zrX, zrY]: readonly number[]) {
  const pointer = chart.getZr().handler as unknown as Pointer;
  const event = { zrX, zrY, preventDefault() {}, stopPropagation() {} };
  for (const name of ["mousemove", "mousedown", "mouseup", "click"]) {
    pointer.dispatch(name, { ...event });
  }
  await Promise.resolve();
}

/** El centro de la barra `at` de la serie `series`, en el lienzo, como la dejó la librería. */
function barMiddle(chart: Chart, series: number, at: number) {
  // La caja de cada barra solo la sabe el modelo de la librería, que no se entrega.
  const model = (chart as unknown as { getModel(): Model }).getModel();
  const layout = model.getSeriesByIndex(series).getData().getItemLayout(at);
  return [layout.x + layout.width / 2, layout.y + layout.height / 2];
}

const CATEGORIES = { type: "category", data: ["Uno", "Dos", "Tres"] };

const BARS: ChartOption = {
  xAxis: CATEGORIES,
  yAxis: { type: "value" },
  series: [
    {
      type: "bar",
      name: "Ventas",
      data: [
        { value: 4, row: 7 },
        { value: 6, row: 3 },
        // Un punto sin fila declarada no se elige.
        { value: 8 },
      ],
    },
  ],
};

describe("el clic sobre un punto", () => {
  it("entrega la fila que la opción declaró y el lugar de su serie", async () => {
    const { chart, picks } = open(BARS);
    await tap(chart, barMiddle(chart, 0, 1));
    await tap(chart, barMiddle(chart, 0, 0));
    expect(picks).toEqual([
      { row: 3, series: 0 },
      { row: 7, series: 0 },
    ]);
    chart.dispose();
  });

  it("un punto sin fila, o fuera de los puntos, no entrega nada", async () => {
    const { chart, picks } = open(BARS);
    await tap(chart, barMiddle(chart, 0, 2));
    await tap(chart, [2, 2]);
    // El mismo gráfico sí entrega el punto que tiene fila: lo de antes no se perdió por sordo.
    await tap(chart, barMiddle(chart, 0, 0));
    expect(picks).toEqual([{ row: 7, series: 0 }]);
    chart.dispose();
  });

  it("sin quien lo escuche, el gráfico no escucha clics", () => {
    const deaf = open(BARS, false);
    expect(listened(deaf.chart)).toEqual([]);
    deaf.chart.dispose();
    // Con quien lo escuche, sí: la prueba de arriba no mira una lista que siempre está vacía.
    const heard = open(BARS);
    expect(listened(heard.chart)).toEqual(expect.arrayContaining(["click", "showtip", "hidetip"]));
    heard.chart.dispose();
  });

  it("la serie es su lugar en la opción, también entre dos series", async () => {
    const { chart, picks } = open({
      xAxis: CATEGORIES,
      yAxis: { type: "value" },
      series: [
        { type: "bar", name: "Una", data: [{ value: 2, row: 0 }] },
        { type: "bar", name: "Otra", data: [{ value: 5, row: 0 }] },
      ],
    });
    await tap(chart, barMiddle(chart, 1, 0));
    expect(picks).toEqual([{ row: 0, series: 1 }]);
    chart.dispose();
  });

  it("vale para un dato con nombre (una torta)", async () => {
    const { chart, picks } = open({
      series: [
        {
          type: "pie",
          // Desde arriba y en el sentido del reloj: «Norte» cubre tres cuartos, de arriba a la
          // derecha, abajo y la izquierda; «Sur», el cuarto de arriba a la izquierda.
          data: [
            { name: "Norte", value: 3, row: 1 },
            { name: "Sur", value: 1, row: 0 },
          ],
        },
      ],
    });
    const { width, height } = SVG_SURFACE;
    const [x, y] = [width / 2, height / 2];
    await tap(chart, [x + 60, y]);
    await tap(chart, [x - 40, y - 40]);
    expect(picks).toEqual([
      { row: 1, series: 0 },
      { row: 0, series: 0 },
    ]);
    chart.dispose();
  });
});

describe("el clic sobre un punto de una línea", () => {
  /** Dos líneas con aviso por eje, como las arma un widget de series: cada punto con su fila. */
  const LINES: ChartOption = {
    tooltip: { trigger: "axis" },
    xAxis: { type: "category", data: ["a", "b", "c", "d"] },
    yAxis: { type: "value" },
    series: [
      { type: "line", name: "Venta", data: [10, 20, 30, 40].map((value, row) => ({ value, row })) },
      { type: "line", name: "Costo", data: [5, 8, 12, 15].map((value, row) => ({ value, row })) },
    ],
  };

  it("un punto que no es el último, que no se ve, se puede elegir igual: entrega su fila y su serie", async () => {
    const { chart, picks } = open(LINES);
    await tap(chart, chart.convertToPixel({ seriesIndex: 0 }, [1, 20]) as number[]);
    expect(picks).toEqual([{ row: 1, series: 0 }]);
    await tap(chart, chart.convertToPixel({ seriesIndex: 1 }, [2, 12]) as number[]);
    expect(picks.at(-1)).toEqual({ row: 2, series: 1 });
  });

  it("el último punto, que sí se ve, también", async () => {
    const { chart, picks } = open(LINES);
    await tap(chart, chart.convertToPixel({ seriesIndex: 0 }, [3, 40]) as number[]);
    expect(picks).toEqual([{ row: 3, series: 0 }]);
  });
});

describe("lo que no es una serie", () => {
  it("un clic en una marca, un eje o la leyenda no es un punto, aunque traiga su serie", () => {
    // Las marcas van mudas (ADR 0194) y en el navegador la leyenda no trae dato: hoy ningún clic
    // así llega, y no se puede tocar en el dibujo. Dibujado en Node, además, la librería le pone a
    // la leyenda el dato de su serie (`componentType: "series"`), así que tampoco serviría.
    for (const componentType of ["markPoint", "markLine", "markArea", "xAxis", "legend"]) {
      expect(pointPick({ componentType, seriesIndex: 0, data: { row: 1 } })).toBeUndefined();
    }
    expect(pointPick({ componentType: "series", seriesIndex: 2, data: { row: 1 } })).toEqual({
      row: 1,
      series: 2,
    });
    expect(pointPick({ componentType: "series", seriesIndex: 0, data: 4 })).toBeNull();
    expect(pointPick({ componentType: "series", data: { row: 1 } })).toBeUndefined();
  });
});

describe("el clic en un árbol", () => {
  it("entrega la fila de la hoja que se tocó", async () => {
    const { chart, picks } = open({
      series: [
        {
          type: "treemap",
          nodeClick: false,
          breadcrumb: { show: false },
          data: [
            { name: "Norte", value: 9, row: 0 },
            { name: "Sur", value: 1, row: 1 },
          ],
        },
      ],
    });
    // «Norte» ocupa casi todo el lienzo; su centro cae en ella.
    const { width, height } = SVG_SURFACE;
    await tap(chart, [width / 3, height / 2]);
    expect(picks).toEqual([{ row: 0, series: 0 }]);
    chart.dispose();
  });
});

describe("el clic en un gráfico con aviso por eje", () => {
  const LINES: ChartOption = {
    tooltip: { trigger: "axis" },
    xAxis: CATEGORIES,
    yAxis: { type: "value", min: 0, max: 100 },
    series: [
      {
        type: "line",
        name: "Ventas",
        data: [
          { value: 90, row: 4 },
          { value: 90, row: 5 },
          { value: 90, row: 6 },
        ],
      },
    ],
  };

  it("elige la categoría bajo el cursor, sin serie", async () => {
    const { chart, picks } = open(LINES);
    // Abajo de la línea, en la columna de «Dos»: no cae sobre ningún punto.
    await tap(chart, chart.convertToPixel({ seriesIndex: 0 }, [1, 10]) as number[]);
    expect(picks).toEqual([{ row: 5, series: null }]);
    chart.dispose();
  });

  it("en un eje de tiempo, también: la fila es la del dato, no su lugar", async () => {
    const day = (n: number) => Date.UTC(2026, 2, n);
    const { chart, picks } = open({
      tooltip: { trigger: "axis" },
      xAxis: { type: "time" },
      yAxis: { type: "value", min: 0, max: 100 },
      series: [
        {
          type: "line",
          name: "Ventas",
          // La fila 1 no tenía instante y el widget la dejó fuera.
          data: [
            { value: [day(1), 90], row: 0 },
            { value: [day(2), 90], row: 2 },
            { value: [day(3), 90], row: 3 },
          ],
        },
      ],
    });
    await tap(chart, chart.convertToPixel({ seriesIndex: 0 }, [day(2), 10]) as number[]);
    expect(picks).toEqual([{ row: 2, series: null }]);
    chart.dispose();
  });

  it("sobre un punto entrega el punto, una sola vez", async () => {
    const { chart, picks } = open({ ...BARS, tooltip: { trigger: "axis" } });
    await tap(chart, barMiddle(chart, 0, 1));
    expect(picks).toEqual([{ row: 3, series: 0 }]);
    chart.dispose();
  });

  it("después de un cambio de datos entrega la fila de los datos nuevos", async () => {
    const { chart, handle, picks } = open(LINES);
    const below = chart.convertToPixel({ seriesIndex: 0 }, [1, 10]) as number[];
    await tap(chart, below);
    handle.setOption({
      ...LINES,
      series: [
        {
          type: "line",
          name: "Ventas",
          data: [
            { value: 90, row: 20 },
            { value: 90, row: 21 },
            { value: 90, row: 22 },
          ],
        },
      ],
    });
    // Al mover el cursor a otra categoría y volver, el aviso se abre con los datos nuevos.
    hover(chart, chart.convertToPixel({ seriesIndex: 0 }, [0, 10]) as number[]);
    await tap(chart, below);
    expect(picks).toEqual([
      { row: 5, series: null },
      { row: 21, series: null },
    ]);
    chart.dispose();
  });

  it("fuera de la grilla, después de pasar por una categoría, no elige nada", async () => {
    const { chart, picks } = open(LINES);
    hover(chart, chart.convertToPixel({ seriesIndex: 0 }, [1, 10]) as number[]);
    // Debajo del eje, entre los rótulos de las categorías: ahí el aviso se cierra.
    const [x = 0] = chart.convertToPixel({ seriesIndex: 0 }, [1, 0]) as number[];
    await tap(chart, [x, SVG_SURFACE.height - 2]);
    expect(picks).toEqual([]);
    chart.dispose();
  });

  it("la categoría es la fila que comparten sus puntos; con filas distintas, nada", async () => {
    const twoSeries = (second: readonly (number | null)[]): ChartOption => ({
      ...LINES,
      series: [
        // La primera serie no tiene fila en «Dos» (un tramo de «Otros»).
        { type: "line", name: "Una", data: [{ value: 90, row: 4 }, { value: 90 }, 90] },
        {
          type: "line",
          name: "Otra",
          data: second.map((row) => (row === null ? { value: 80 } : { value: 80, row })),
        },
      ],
    });
    const below = (chart: Chart, at: number) =>
      chart.convertToPixel({ seriesIndex: 0 }, [at, 10]) as number[];
    // En «Dos» solo la segunda tiene fila: es esa, aunque no sea la primera serie del aviso.
    const shared = open(twoSeries([4, 5, null]));
    await tap(shared.chart, below(shared.chart, 1));
    // En «Uno» las dos tienen la fila 4: es la 4.
    await tap(shared.chart, below(shared.chart, 0));
    expect(shared.picks).toEqual([
      { row: 5, series: null },
      { row: 4, series: null },
    ]);
    shared.chart.dispose();
    // Una fila por categoría y serie: la categoría no es una fila, y no se elige nada.
    const split = open(twoSeries([9, 5, null]));
    await tap(split.chart, below(split.chart, 0));
    expect(split.picks).toEqual([]);
    split.chart.dispose();
  });

  it("con el eje acercado, la fila es la del dato aunque se vean menos", async () => {
    const six = ["Uno", "Dos", "Tres", "Cuatro", "Cinco", "Seis"];
    const { chart, picks } = open({
      ...LINES,
      xAxis: { type: "category", data: six },
      dataZoom: [{ type: "inside", startValue: 3, endValue: 5 }],
      series: [
        {
          type: "line",
          name: "Ventas",
          data: six.map((_, i) => ({ value: 90, row: 10 + i })),
        },
      ],
    });
    await tap(chart, chart.convertToPixel({ seriesIndex: 0 }, [4, 10]) as number[]);
    expect(picks).toEqual([{ row: 14, series: null }]);
    chart.dispose();
  });

  it("si el gráfico se suelta antes de terminar el clic, no entrega nada", async () => {
    const { chart, picks } = open(LINES);
    const pointer = chart.getZr().handler as unknown as Pointer;
    const [zrX, zrY] = chart.convertToPixel({ seriesIndex: 0 }, [1, 10]) as number[];
    for (const name of ["mousemove", "mousedown", "mouseup", "click"]) {
      pointer.dispatch(name, { zrX, zrY, preventDefault() {}, stopPropagation() {} });
    }
    chart.dispose();
    await Promise.resolve();
    expect(picks).toEqual([]);
  });

  it("sin aviso por eje, un clic fuera de los puntos no elige nada", async () => {
    const { chart, picks } = open({ ...LINES, tooltip: { trigger: "item" } });
    await tap(chart, chart.convertToPixel({ seriesIndex: 0 }, [1, 10]) as number[]);
    // Sobre el símbolo del mismo punto, sí.
    await tap(chart, chart.convertToPixel({ seriesIndex: 0 }, [1, 90]) as number[]);
    expect(picks).toEqual([{ row: 5, series: 0 }]);
    chart.dispose();
  });
});

describe("la fila de un dato", () => {
  const rejected = (option: ChartOption) => {
    try {
      checkChartOption(option);
    } catch (error) {
      return error instanceof ChartOptionError ? error.path : "otro error";
    }
    return null;
  };

  it("va en un dato, un nodo, un flujo o un hijo de un árbol", () => {
    expect(rejected(BARS)).toBeNull();
    expect(
      rejected({
        series: [
          {
            type: "tree",
            data: [{ name: "Raíz", children: [{ name: "Hoja", value: 1, row: 2 }] }],
          },
        ],
      }),
    ).toBeNull();
    expect(
      rejected({
        series: [
          {
            type: "sankey",
            data: [
              { name: "A", row: 0 },
              { name: "B", row: 1 },
            ],
            links: [{ source: "A", target: "B", value: 1, row: 2 }],
          },
        ],
      }),
    ).toBeNull();
    // Los otros nombres de la librería para los nodos y los flujos.
    expect(
      rejected({
        series: [
          {
            type: "sankey",
            nodes: [
              { name: "A", row: 0 },
              { name: "B", row: 1 },
            ],
            edges: [{ source: "A", target: "B", value: 1, row: 2 }],
          },
        ],
      }),
    ).toBeNull();
  });

  it("en las filas de un conjunto de datos, `row` es una columna, no una fila declarada", () => {
    // Las claves de `dataset.source` son los nombres de las columnas que trae el dato: una que se
    // llame «row» no se puede rechazar. Esos puntos no se eligen: la capa solo lee `series[i].data`
    // (y hoy ni registra el conjunto de datos de la librería, `lib.ts`).
    expect(
      rejected({
        dataset: { source: [{ dia: "Uno", row: 3, ventas: 5 }] },
        xAxis: { type: "category" },
        yAxis: { type: "value" },
        series: [{ type: "bar" }],
      }),
    ).toBeNull();
  });

  it("la opción que se dibuja conserva la fila de cada dato, en cada muestra y variante", () => {
    const samples: Array<readonly [string, ChartOption]> = [
      ...Object.entries(FIXTURES),
      ...VARIANTS,
    ];
    for (const [name, sample] of samples) {
      let next = 0;
      const tag = (item: unknown): unknown => {
        const row = next++;
        if (item !== null && typeof item === "object" && !Array.isArray(item)) {
          const { children, ...rest } = item as Record<string, unknown>;
          return {
            ...rest,
            row,
            ...(Array.isArray(children) ? { children: children.map(tag) } : {}),
          };
        }
        return { value: item, row };
      };
      const tagged: ChartOption = {
        ...sample,
        series: sample.series.map((series) => {
          const out: Record<string, unknown> = { ...series };
          for (const key of ["data", "nodes", "links", "edges"]) {
            if (Array.isArray(series[key])) out[key] = (series[key] as unknown[]).map(tag);
          }
          return out as ChartOption["series"][number];
        }),
      };
      const rowsOf = (option: { series: unknown }) => {
        const found: string[] = [];
        const visit = (item: unknown, path: string) => {
          if (item === null || typeof item !== "object" || Array.isArray(item)) return;
          const { row, children } = item as { row?: unknown; children?: unknown };
          if (row !== undefined) found.push(`${path}=${String(row)}`);
          if (!Array.isArray(children)) return;
          for (const [i, child] of children.entries()) visit(child, `${path}.${i}`);
        };
        for (const [i, series] of (option.series as Record<string, unknown>[]).entries()) {
          for (const key of ["data", "nodes", "links", "edges"]) {
            const list = series[key];
            if (!Array.isArray(list)) continue;
            for (const [j, item] of list.entries()) visit(item, `${i}.${key}.${j}`);
          }
        }
        return found;
      };
      const given = rowsOf(tagged);
      expect(given.length, name).toBe(next);
      expect(rowsOf(drawableOption(tagged, false, MARKED) as { series: unknown }), name).toEqual(
        given,
      );
    }
  });

  it("el aviso lo abre la capa, al mover el cursor y al hacer clic", () => {
    // El clic en una categoría elige la que ubicó el aviso en ese mismo clic: con el aviso solo al
    // mover el cursor, un clic sin moverlo elegiría la de antes.
    for (const triggerOn of ["mousemove", "click", "none"]) {
      expect(rejected({ ...BARS, tooltip: { trigger: "axis", triggerOn } })).toBe(
        "tooltip.triggerOn",
      );
      expect(rejected({ ...BARS, xAxis: { ...CATEGORIES, axisPointer: { triggerOn } } })).toBe(
        "xAxis.axisPointer.triggerOn",
      );
    }
    const drawn = drawableOption({ ...BARS, tooltip: { trigger: "axis" } }, false, MARKED);
    expect((drawn.tooltip as { triggerOn?: unknown }).triggerOn).toBe(TOOLTIP_TRIGGER);
    expect(TOOLTIP_TRIGGER).toBe("mousemove|click");
  });

  it("fuera de un dato, o sin ser un entero desde cero, se rechaza", () => {
    expect(
      rejected({ xAxis: { ...CATEGORIES, row: 1 }, yAxis: {}, series: [{ type: "bar" }] }),
    ).toBe("xAxis.row");
    expect(rejected({ series: [{ type: "bar", row: 1, data: [] }] })).toBe("series[0].row");
    for (const row of [-1, 1.5, "1", null]) {
      expect(rejected({ series: [{ type: "bar", data: [{ value: 1, row }] }] })).toBe(
        "series[0].data[0].row",
      );
    }
  });
});
