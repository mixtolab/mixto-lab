/**
 * Un texto de un autor o de los datos no le cambia nada a la página (ADR 0218). Cada texto
 * de cada gráfico de muestra pasa a ser cada clave de `Object.prototype` (como nombre de serie,
 * pila, categoría, nombre de dato, de eje, de marca y de nodo): el dibujo no falla, no quita ni
 * pone piezas, no toca ningún objeto global y no deja nada que cambie el dibujo siguiente.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { chartTheme, factoryTheme } from "@mixto/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChart } from "./chart";
import type { ChartOption } from "./option";
import { picture, SVG_SURFACE, svgOf, withTooltip } from "./testing/draw";
import { FIXTURES } from "./testing/fixtures";
import {
  casesOf,
  globalsSnapshot,
  HOSTILE_TEXTS,
  type HostileCase,
  placesOf,
  SAMPLE_CHARTS,
  shapesOf,
} from "./testing/hostile-text";
import { MARKED } from "./testing/marked-values";

/** Lo que se lee del modelo de la librería: el color de una serie, lo elegido y la leyenda. */
interface Models {
  getSeriesByIndex(index: number): {
    getData(): {
      getVisual(key: "style"): { stroke?: unknown; fill?: unknown };
      /** Con qué se pinta la marca: una línea, con su trazo; una barra, con su relleno. */
      getVisual(key: "drawType"): "stroke" | "fill";
    };
    isSelected(dataIndex: number): boolean;
    getSelectedDataIndices(): number[];
  };
  getComponent(type: "legend"): { isSelected(name: string): boolean };
}

let restore: () => void;
beforeAll(() => {
  restore = withTooltip();
});
afterAll(() => restore());

const theme = chartTheme(factoryTheme, "light");
/** Antes de dibujar nada: una prueba que contamina no esconde la contaminación de otra. */
const CLEAN = globalsSnapshot();

/** Se abre con `from` y se redibuja con `to` por la capa (`handle.setOption`), como al filtrar. */
function redrawn(from: ChartOption, to: ChartOption): string {
  const settings = { theme, option: from, values: MARKED, language: "es", motion: false } as const;
  const { chart, handle } = openChart(null, settings, SVG_SURFACE);
  try {
    handle.setOption(to);
    return svgOf(chart);
  } finally {
    chart.dispose();
  }
}

/** En reposo, y con el primer dato resaltado y su aviso abierto. */
function draw(option: ChartOption): { rest: string; tip: string } {
  const settings = { theme, option, values: MARKED, language: "es", motion: false } as const;
  const { chart } = openChart(null, settings, SVG_SURFACE);
  try {
    const rest = svgOf(chart);
    chart.dispatchAction({ type: "highlight", seriesIndex: 0, dataIndex: 0 });
    chart.dispatchAction({ type: "showTip", seriesIndex: 0, dataIndex: 0 });
    return { rest, tip: svgOf(chart) };
  } finally {
    chart.dispose();
  }
}

/**
 * Lo que sale mal en un caso: el texto hostil contra su control, al dibujar de cero y al redibujar
 * sobre un gráfico abierto con los textos comunes. Cada caso dibuja el caso y su control.
 */
function problemsOf(option: ChartOption, one: HostileCase): string[] {
  const problems: string[] = [];
  const twin = draw(one.control);
  const control = {
    shapes: shapesOf(twin.rest),
    places: placesOf(picture(twin.rest)),
    shown: `${twin.rest}${twin.tip}`,
  };
  let drawn: { rest: string; tip: string };
  try {
    drawn = draw(one.hostile);
  } catch (error) {
    problems.push(`${one.label}: ${String(error)}`);
    return problems;
  }
  if (globalsSnapshot() !== CLEAN) {
    problems.push(`${one.label}: cambió un objeto global`);
    return problems;
  }
  if (shapesOf(drawn.rest) !== control.shapes) {
    problems.push(`${one.label}: ${shapesOf(drawn.rest)} piezas en vez de ${control.shapes}`);
  } else if (placesOf(picture(drawn.rest)) !== control.places) {
    problems.push(`${one.label}: una pieza queda en otro lugar`);
  }
  // Lo que el control escribe, el caso también: el texto llega a dibujarse.
  const shown = `${drawn.rest}${drawn.tip}`;
  for (const [common, hostile] of one.pairs) {
    if (control.shown.includes(`>${common}<`) && !shown.includes(`>${hostile}<`)) {
      problems.push(`${one.label}: no se ve «${hostile}»`);
    }
  }
  // El mismo caso al redibujar sobre un gráfico abierto con textos comunes: la librería mezcla
  // y compara lo nuevo con lo que ya tenía, otro camino que el primer dibujo.
  let again: string;
  try {
    again = redrawn(option, one.hostile);
  } catch (error) {
    problems.push(`${one.label}, al redibujar: ${String(error)}`);
    return problems;
  }
  if (globalsSnapshot() !== CLEAN) {
    problems.push(`${one.label}, al redibujar: cambió un objeto global`);
    return problems;
  }
  if (shapesOf(again) !== control.shapes) {
    problems.push(
      `${one.label}, al redibujar: ${shapesOf(again)} piezas en vez de ${control.shapes}`,
    );
  } else if (placesOf(picture(again)) !== placesOf(picture(redrawn(option, one.control)))) {
    problems.push(`${one.label}, al redibujar: una pieza queda en otro lugar`);
  }
  for (const [common, hostile] of one.pairs) {
    if (twin.rest.includes(`>${common}<`) && !again.includes(`>${hostile}<`)) {
      problems.push(`${one.label}, al redibujar: no se ve «${hostile}»`);
    }
  }
  return problems;
}

describe("un texto que se llama como una clave de Object.prototype", () => {
  it("recorre todas las claves propias de Object.prototype", () => {
    expect(HOSTILE_TEXTS).toContain("__proto__");
    expect(HOSTILE_TEXTS).toEqual(
      expect.arrayContaining(["constructor", "hasOwnProperty", "toString", "valueOf"]),
    );
    expect(HOSTILE_TEXTS).toHaveLength(Object.getOwnPropertyNames(Object.prototype).length);
  });

  // Un grupo por gráfico de muestra y una prueba por caso: los casos de un gráfico juntos
  // pasan los 2 s de puro cálculo, y con la máquina cargada se comían los 5 s de una sola prueba.
  describe.each(SAMPLE_CHARTS)("%s: se dibuja igual, sin tocar nada global", (label, option) => {
    let before: string;
    beforeAll(() => {
      before = picture(draw(option).rest);
    });

    const cases = casesOf(label, option).map((one) => [one.label, one] as const);
    it.each(cases)("%s", (_, one) => {
      expect(problemsOf(option, one)).toEqual([]);
    });

    // Va después de todos los casos: lo que la librería guarda entre un dibujo y otro (el ancho de
    // cada texto) quedó entero.
    it("después de sus casos se dibuja como al principio", () => {
      expect(picture(draw(option).rest)).toBe(before);
    });
  });
});

describe("dos series con el mismo nombre", () => {
  /** El color que la librería le dio a cada serie, en orden. */
  function seriesColors(option: ChartOption): string[] {
    const settings = { theme, option, values: MARKED, language: "es", motion: false } as const;
    const { chart } = openChart(null, settings, SVG_SURFACE);
    const model = (chart as unknown as { getModel(): Models }).getModel();
    const colors = option.series.map((_, index) => {
      // No «el trazo si hay»: el trazo de una barra es su borde, del color del fondo (ADR 0215).
      const data = model.getSeriesByIndex(index).getData();
      return String(data.getVisual("style")[data.getVisual("drawType")]);
    });
    chart.dispose();
    return colors;
  }

  it.each(["line", "bar"] as const)("no comparten color: %s", (type) => {
    const base = FIXTURES[type];
    const two = { ...base, series: base.series.slice(0, 2) };
    const same = { ...two, series: two.series.map((s) => ({ ...s, name: "Norte" })) };
    const distinct = seriesColors(two);
    expect(new Set(distinct).size).toBe(2);
    expect(seriesColors(same)).toEqual(distinct);
  });

  it("una proyección sí lleva el color de la serie que continúa", () => {
    const base = FIXTURES.line;
    const real = { type: "line", name: "Norte", data: [3, 5, 2, null, null] } as const;
    const option: ChartOption = {
      ...base,
      series: [
        real,
        { ...real, projected: true, data: [null, null, 2, 8, 6] },
        { type: "line" as const, name: "Norte", data: [1, 4, 6, 3, 2] },
      ],
    };
    const [first, projection, other] = seriesColors(option);
    expect(projection).toBe(first);
    expect(other).not.toBe(first);
  });
});

/** Abre un gráfico por la capa y entrega también el modelo de la librería. */
function opened(option: ChartOption) {
  const settings = { theme, option, values: MARKED, language: "es", motion: false } as const;
  const { chart } = openChart(null, settings, SVG_SURFACE);
  const model = (chart as unknown as { getModel(): Models }).getModel();
  return { chart, model };
}

/** El color que la librería le dio a cada serie, en orden; también a las apagadas. */
function colorsOf(model: Models, count: number): string[] {
  return Array.from({ length: count }, (_, index) => {
    const style = model.getSeriesByIndex(index).getData().getVisual("style");
    return String(style.stroke ?? style.fill);
  });
}

describe("una serie apagada en la leyenda desde el primer dibujo", () => {
  const line = (name: string, data: number[]) => ({ type: "line" as const, name, data });
  const three = (names: readonly [string, string, string], hidden?: string): ChartOption => ({
    ...FIXTURES.line,
    legend: hidden === undefined ? {} : { selected: { [hidden]: false } },
    series: [
      line(names[0], [3, 5, 2, 8, 6]),
      line(names[1], [1, 4, 6, 3, 2]),
      line(names[2], [2, 2, 4, 5, 7]),
    ],
  });
  /** Los colores de tres series que se ven todas y se llaman distinto. */
  const reference = (): string[] => {
    const { chart, model } = opened(three(["Alfa", "Beta", "Gama"]));
    const colors = colorsOf(model, 3);
    chart.dispose();
    return colors;
  };

  // La librería pide el color de todas las series; la capa las tiene que tomar a todas. Una serie
  // apagada que pidiera por su nombre se mezclaría con las claves de lugar (`serie 0`) o con otra
  // serie del mismo nombre, y la que se ve cambiaría de color al prender la apagada.
  it.each([
    ["se llama como la clave de lugar de otra serie", ["Alfa", "serie 0", "Gama"], "serie 0"],
    ["se llama como otra serie apagada", ["Norte", "Norte", "Sur"], "Norte"],
    ["se llama como la serie que sigue", ["Sur", "Norte", "Norte"], "Norte"],
    ["se llama como una clave de Object.prototype", ["Alfa", "__proto__", "Gama"], "__proto__"],
  ] as const)("cada serie guarda su color de lugar: la apagada %s", (_, names, hidden) => {
    const expected = reference();
    expect(new Set(expected).size).toBe(3);
    const { chart, model } = opened(three(names, hidden));
    try {
      expect(model.getComponent("legend").isSelected(hidden)).toBe(false);
      expect(colorsOf(model, 3)).toEqual(expected);
      // Prenderla con un clic no le cambia el color a ninguna.
      chart.dispatchAction({ type: "legendToggleSelect", name: hidden });
      expect(model.getComponent("legend").isSelected(hidden)).toBe(true);
      expect(colorsOf(model, 3)).toEqual(expected);
    } finally {
      chart.dispose();
    }
  });
});

describe("acciones sobre un texto que se llama como una clave de Object.prototype", () => {
  // Elegir un dato por su nombre: la librería guarda lo elegido con el nombre como clave.
  it.each(HOSTILE_TEXTS)("elegir y soltar el dato «%s»", (text) => {
    const pie = FIXTURES.pie.series[0];
    const option: ChartOption = {
      ...FIXTURES.pie,
      series: [
        {
          ...pie,
          type: "pie",
          selectedMode: "multiple",
          data: [
            { name: "Norte", value: 100 },
            { name: text, value: 80 },
            { name: "Sur", value: 60 },
          ],
        },
      ],
    };
    const { chart, model } = opened(option);
    const series = () => model.getSeriesByIndex(0);
    try {
      // Nada elegido al abrir: un nombre heredado (`toString`) no cuenta como elegido.
      expect([0, 1, 2].map((i) => series().isSelected(i))).toEqual([false, false, false]);
      chart.dispatchAction({ type: "select", seriesIndex: 0, name: text });
      expect([0, 1, 2].map((i) => series().isSelected(i))).toEqual([false, true, false]);
      expect(series().getSelectedDataIndices()).toEqual([1]);
      chart.dispatchAction({ type: "toggleSelect", seriesIndex: 0, name: text });
      expect([0, 1, 2].map((i) => series().isSelected(i))).toEqual([false, false, false]);
      expect(series().getSelectedDataIndices()).toEqual([]);
      chart.dispatchAction({ type: "toggleSelect", seriesIndex: 0, name: text });
      expect(series().getSelectedDataIndices()).toEqual([1]);
      expect(globalsSnapshot()).toBe(CLEAN);
    } finally {
      chart.dispose();
    }
  });

  // Tocar la leyenda por nombre: la leyenda guarda qué está prendido con el nombre como clave, y
  // el aviso de que cambió lleva un mapa por nombre.
  it.each(HOSTILE_TEXTS)("apagar y prender en la leyenda la serie «%s»", (text) => {
    const option: ChartOption = {
      ...FIXTURES.line,
      legend: {},
      series: [
        { type: "line", name: "Norte", data: [3, 5, 2, 8, 6] },
        { type: "line", name: text, data: [1, 4, 6, 3, 2] },
      ],
    };
    const { chart, model } = opened(option);
    const seen: Array<{ own: boolean; value: unknown }> = [];
    // Cada acción avisa con su propio evento; todos llevan el mapa por nombre.
    const events = [
      "legendselectchanged",
      "legendselected",
      "legendunselected",
      "legendselectall",
      "legendinverseselect",
    ];
    for (const name of events) {
      chart.on(name, (event) => {
        const selected = (event as { selected: object }).selected;
        const own = Object.getOwnPropertyDescriptor(selected, text);
        seen.push({ own: own !== undefined, value: own?.value });
      });
    }
    const shown = () => model.getComponent("legend").isSelected(text);
    try {
      expect(shown()).toBe(true);
      chart.dispatchAction({ type: "legendUnSelect", name: text });
      expect(shown()).toBe(false);
      chart.dispatchAction({ type: "legendToggleSelect", name: text });
      expect(shown()).toBe(true);
      chart.dispatchAction({ type: "legendToggleSelect", name: text });
      expect(shown()).toBe(false);
      chart.dispatchAction({ type: "legendSelect", name: text });
      expect(shown()).toBe(true);
      chart.dispatchAction({ type: "legendInverseSelect" });
      expect(shown()).toBe(false);
      expect(model.getComponent("legend").isSelected("Norte")).toBe(false);
      chart.dispatchAction({ type: "legendAllSelect" });
      expect(shown()).toBe(true);
      // Cada aviso dice, como clave propia, en qué quedó la serie.
      expect(seen).toEqual(
        [false, true, false, true, false, true].map((value) => ({ own: true, value })),
      );
      expect(globalsSnapshot()).toBe(CLEAN);
    } finally {
      chart.dispose();
    }
  });
});

describe("la regla de la librería: ningún objeto puede pisar hasOwnProperty", () => {
  // La carpeta de un paquete instalado, sin pasar por lo que exporta.
  const require = createRequire(import.meta.url);
  // `dist/` tiene su propio `package.json`: se sube hasta el que lleva el nombre del paquete.
  const packageDir = (name: string, from?: string): string => {
    let dir = dirname(require.resolve(name, from === undefined ? undefined : { paths: [from] }));
    const named = () => {
      const file = join(dir, "package.json");
      return existsSync(file) && JSON.parse(readFileSync(file, "utf8")).name === name;
    };
    while (!named()) {
      if (dirname(dir) === dir) throw new Error(`no package.json for ${name}`);
      dir = dirname(dir);
    }
    return dir;
  };

  it("no queda ninguna llamada x.hasOwnProperty(k) en lo que se puede cargar", () => {
    const echarts = packageDir("echarts");
    const zrender = packageDir("zrender", echarts);
    const calls: string[] = [];
    const read: string[] = [];
    for (const root of [echarts, zrender]) {
      for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
        // `dist/` son los paquetes armados y `src/` el código fuente: nada de la capa los carga.
        if (!file.endsWith(".js") || /(^|\/)(dist|src)\//.test(file)) continue;
        read.push(file);
        const text = readFileSync(join(root, file), "utf8");
        for (const [index, line] of text.split("\n").entries()) {
          if (/(?<!\bprototype)\.hasOwnProperty\(/.test(line)) calls.push(`${file}:${index + 1}`);
        }
      }
    }
    // Que no pase por no haber leído nada: los dos archivos que la capa carga de verdad.
    expect(read).toEqual(expect.arrayContaining(["lib/util/model.js", "lib/core/LRU.js"]));
    expect(calls).toEqual([]);
  });

  it("una etiqueta con una clave que se llama hasOwnProperty se dibuja", () => {
    // Como llega de un documento guardado: la clave es propia.
    const label: unknown = JSON.parse('{"show": true, "hasOwnProperty": 1}');
    const option: ChartOption = {
      ...FIXTURES.line,
      series: FIXTURES.line.series.map((one) => ({ ...one, label })),
    };
    const { chart } = opened(option);
    try {
      // Las etiquetas de los datos: el 5 y el 3 no están entre las marcas del eje.
      expect(svgOf(chart)).toContain(">‹number 5›<");
      expect(svgOf(chart)).toContain(">‹number 3›<");
    } finally {
      chart.dispose();
    }
  });
});
