/**
 * A text from an author or from the data changes nothing on the page (ADR 0218). Each text of each
 * sample chart becomes each key of `Object.prototype` (as name of series, stack, category, datum,
 * axis, mark and node): the drawing does not fail, does not remove or add pieces, touches no global
 * object and leaves nothing that changes the next drawing.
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

/** What is read from the library model: the color of a series, what is chosen and the legend. */
interface Models {
  getSeriesByIndex(index: number): {
    getData(): {
      getVisual(key: "style"): { stroke?: unknown; fill?: unknown };
      /** What the mark is painted with: a line, with its stroke; a bar, with its fill. */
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
/** Before drawing anything: a test that contaminates does not hide another's contamination. */
const CLEAN = globalsSnapshot();

/**
 * It is opened with `from` and redrawn with `to` through the layer (`handle.setOption`), as on
 * filtering.
 */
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

/** At rest, and with the first datum highlighted and its tooltip open. */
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
 * What goes wrong in a case: the hostile text against its control, on drawing from zero and on
 * redrawing over a chart open with the common texts. Each case draws the case and its control.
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
  // What the control writes, the case too: the text gets drawn.
  const shown = `${drawn.rest}${drawn.tip}`;
  for (const [common, hostile] of one.pairs) {
    if (control.shown.includes(`>${common}<`) && !shown.includes(`>${hostile}<`)) {
      problems.push(`${one.label}: no se ve «${hostile}»`);
    }
  }
  // The same case on redrawing over a chart open with common texts: the library mixes and compares
  // the new with what it already had, another path than the first drawing.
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

  // One group per sample chart and one test per case: the cases of a chart together pass the 2 s of
  // pure calculation, and with the machine loaded they ate up the 5 s of a single test.
  describe.each(SAMPLE_CHARTS)("%s: se dibuja igual, sin tocar nada global", (label, option) => {
    let before: string;
    beforeAll(() => {
      before = picture(draw(option).rest);
    });

    const cases = casesOf(label, option).map((one) => [one.label, one] as const);
    it.each(cases)("%s", (_, one) => {
      expect(problemsOf(option, one)).toEqual([]);
    });

    // It goes after all the cases: what the library keeps between one drawing and another (the
    // width of each text) stayed whole.
    it("después de sus casos se dibuja como al principio", () => {
      expect(picture(draw(option).rest)).toBe(before);
    });
  });
});

describe("dos series con el mismo nombre", () => {
  /** The color the library gave each series, in order. */
  function seriesColors(option: ChartOption): string[] {
    const settings = { theme, option, values: MARKED, language: "es", motion: false } as const;
    const { chart } = openChart(null, settings, SVG_SURFACE);
    const model = (chart as unknown as { getModel(): Models }).getModel();
    const colors = option.series.map((_, index) => {
      // Not "the stroke if there is one": the stroke of a bar is its border, of the background
      // color (ADR 0215).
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

/** Opens a chart through the layer and also delivers the library model. */
function opened(option: ChartOption) {
  const settings = { theme, option, values: MARKED, language: "es", motion: false } as const;
  const { chart } = openChart(null, settings, SVG_SURFACE);
  const model = (chart as unknown as { getModel(): Models }).getModel();
  return { chart, model };
}

/** The color the library gave each series, in order; also to the switched-off ones. */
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
  /** The colors of three series that are all seen and have different names. */
  const reference = (): string[] => {
    const { chart, model } = opened(three(["Alfa", "Beta", "Gama"]));
    const colors = colorsOf(model, 3);
    chart.dispose();
    return colors;
  };

  // The library asks for the color of all series; the layer has to take them all. A switched-off
  // series that asked by its name would mix with the place keys (`serie 0`) or with another series
  // of the same name, and the one in view would change color on switching on the off one.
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
      // Switching it on with a click changes no color.
      chart.dispatchAction({ type: "legendToggleSelect", name: hidden });
      expect(model.getComponent("legend").isSelected(hidden)).toBe(true);
      expect(colorsOf(model, 3)).toEqual(expected);
    } finally {
      chart.dispose();
    }
  });
});

describe("acciones sobre un texto que se llama como una clave de Object.prototype", () => {
  // Choose a datum by its name: the library keeps what is chosen with the name as key.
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
      // Nothing chosen on opening: an inherited name (`toString`) does not count as chosen.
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

  // Touch the legend by name: the legend keeps what is switched on with the name as key, and the
  // notice that it changed carries a map by name.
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
    // Each action notifies with its own event; all carry the map by name.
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
      // Each notice says, as an own key, how the series ended up.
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
  // The folder of an installed package, without going through what it exports.
  const require = createRequire(import.meta.url);
  // `dist/` has its own `package.json`: one goes up to the one carrying the package name.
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
        // `dist/` are the built packages and `src/` the source code: nothing of the layer loads
        // them.
        if (!file.endsWith(".js") || /(^|\/)(dist|src)\//.test(file)) continue;
        read.push(file);
        const text = readFileSync(join(root, file), "utf8");
        for (const [index, line] of text.split("\n").entries()) {
          if (/(?<!\bprototype)\.hasOwnProperty\(/.test(line)) calls.push(`${file}:${index + 1}`);
        }
      }
    }
    // That it does not pass for not having read anything: the two files the layer really loads.
    expect(read).toEqual(expect.arrayContaining(["lib/util/model.js", "lib/core/LRU.js"]));
    expect(calls).toEqual([]);
  });

  it("una etiqueta con una clave que se llama hasOwnProperty se dibuja", () => {
    // As it arrives from a saved document: the key is own.
    const label: unknown = JSON.parse('{"show": true, "hasOwnProperty": 1}');
    const option: ChartOption = {
      ...FIXTURES.line,
      series: FIXTURES.line.series.map((one) => ({ ...one, label })),
    };
    const { chart } = opened(option);
    try {
      // The data labels: 5 and 3 are not among the axis marks.
      expect(svgOf(chart)).toContain(">‹number 5›<");
      expect(svgOf(chart)).toContain(">‹number 3›<");
    } finally {
      chart.dispose();
    }
  });
});
