/**
 * El mismo gráfico con el tema de fábrica y con uno absurdo, en claro y en oscuro: todo color,
 * letra y tamaño de lo dibujado sale del tema activo, en reposo, resaltado, con el aviso abierto
 * y con el cursor encima. Se mira el dibujo, no el estilo que arma la capa: lo que la librería
 * ponga por su cuenta también se ve.
 */
import { type ChartTheme, chartTheme, factoryTheme, THEME_MODES } from "@mixto/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { toHex } from "./color";
import { CHART_SERIES_TYPES, type ChartOption } from "./option";
import { absurdTheme } from "./testing/absurd-theme";
import {
  drawFrames,
  type Frames,
  painted,
  picture,
  rgbOf,
  SVG_SURFACE,
  svgOf,
  withTooltip,
} from "./testing/draw";
import { FIXTURES } from "./testing/fixtures";
import { MARKED } from "./testing/marked-values";
import { VARIANTS } from "./testing/variants";

let restore: () => void;
beforeAll(() => {
  restore = withTooltip();
});
afterAll(() => restore());

const rgb = (color: string) => String(rgbOf(toHex(color)));

function themeColors(theme: ChartTheme): Set<string> {
  return new Set(
    [
      ...theme.categorical,
      ...theme.sequential,
      theme.background,
      theme.text,
      theme.axis,
      theme.axisLabel,
      theme.grid,
      ...Object.values(theme.tooltip),
    ].map(rgb),
  );
}

/** Una mezcla de dos pasos seguidos de la escala secuencial, que es como la librería la recorre. */
function betweenSequential(theme: ChartTheme, color: string): boolean {
  const stops = theme.sequential.map((c) => rgb(c).split(",").map(Number));
  const target = color.split(",").map(Number);
  return stops.slice(1).some((to, i) => {
    const from = stops[i] ?? to;
    return Array.from({ length: 401 }, (_, step) => step / 400).some((t) =>
      target.every((value, c) => {
        const mixed = (from[c] ?? 0) + ((to[c] ?? 0) - (from[c] ?? 0)) * t;
        return Math.abs(mixed - value) <= 1.5;
      }),
    );
  });
}

/** Lo pintado que no sale del tema, dicho con el cuadro donde se vio. */
function outsiders(theme: ChartTheme, frames: Frames, scale = false): string[] {
  const allowed = themeColors(theme);
  const found = new Set<string>();
  for (const [kind, list] of Object.entries({ ...frames, rest: [frames.rest] })) {
    for (const svg of list) {
      const seen = painted(svg);
      for (const color of seen.colors) {
        // Con escala continua, el color de un valor (el indicador bajo el cursor) es una mezcla.
        if (!allowed.has(color) && !(scale && betweenSequential(theme, color))) {
          found.add(`${kind}: color ${color}`);
        }
      }
      for (const color of seen.stops) {
        if (!allowed.has(color) && !betweenSequential(theme, color)) {
          found.add(`${kind}: degradado ${color}`);
        }
      }
      for (const family of seen.families) {
        if (family !== theme.font.family) found.add(`${kind}: letra ${family}`);
      }
      for (const size of seen.sizes) {
        if (size !== `${theme.font.size}px`) found.add(`${kind}: tamaño ${size}`);
      }
    }
  }
  return [...found].sort();
}

const THEMES = [
  ["de fábrica", factoryTheme],
  ["absurdo", absurdTheme()],
] as const;
const CASES = THEMES.flatMap(([name, tokens]) =>
  THEME_MODES.flatMap((mode) =>
    CHART_SERIES_TYPES.map((type) => ({ name, mode, type, theme: chartTheme(tokens, mode) })),
  ),
);

describe.each(CASES)("tema $name, $mode, $type", ({ type, theme }) => {
  it("todo lo dibujado sale del tema activo, también resaltado y con el aviso", () => {
    const frames = drawFrames(theme, FIXTURES[type]);
    expect(outsiders(theme, frames, FIXTURES[type].visualMap !== undefined)).toEqual([]);

    // Un dibujo vacío, sin resaltado o sin aviso pasaría la comprobación de arriba.
    const rest = painted(frames.rest);
    const paletteDrawn = type === "heatmap" ? theme.sequential : theme.categorical.slice(0, 1);
    for (const color of paletteDrawn) expect(rest.colors).toContain(rgb(color));
    expect([...rest.families]).toEqual([theme.font.family]);
    expect([...rest.sizes]).toEqual([`${theme.font.size}px`]);
    // Resaltar cambia el dibujo: cada serie por separado, no solo alguna.
    const rested = picture(frames.rest);
    for (const lit of frames.highlighted) expect(picture(lit)).not.toBe(rested);
    expect(frames.hovered.some((svg) => picture(svg) !== rested)).toBe(true);
    const noticed = (svg: string) => painted(svg).colors.has(rgb(theme.tooltip.background));
    if (type === "tree") {
      // La librería no abre por índice el aviso de un nodo del árbol (su sistema de coordenadas
      // no ubica un dato): se abre con el cursor encima, que es como lo abre una persona.
      expect(frames.hovered.filter(noticed).length).toBeGreaterThan(0);
    } else {
      expect(frames.tooltip.filter(noticed)).toHaveLength(frames.tooltip.length);
    }
    expect(frames.tooltip.length).toBeGreaterThan(0);
  });

  it("cada etiqueta se lee sobre lo que tiene detrás y ninguna tapa la marca que nombra", () => {
    expectLabelsRead(theme, FIXTURES[type]);
  });
});

/**
 * Una etiqueta se lee sobre lo que tiene detrás (su contorno o el rectángulo que la contiene), en
 * reposo, resaltada y elegida, y su fondo no tapa la marca que nombra (revisión: el fondo
 * de una etiqueta del árbol de rectángulos lo tapaba entero). La capa no puede leerse mejor que el
 * texto del tema sobre su fondo: el tema absurdo, a propósito, no llega al mínimo.
 */
function expectLabelsRead(theme: ChartTheme, option: ChartOption): void {
  const floor = Math.min(MIN_CONTRAST, contrast(toHex(theme.text), toHex(theme.background)));
  const frames = drawFrames(theme, option);
  for (const svg of [frames.rest, ...frames.highlighted, ...frames.selected]) {
    expect(unreadable(svg, floor)).toEqual([]);
    expect(covered(svg, theme)).toEqual([]);
  }
}

/** El mínimo de contraste de una letra de cuerpo (WCAG 2.2, 1.4.3). */
const MIN_CONTRAST = 4.5;

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(one: string, other: string): number {
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

type Box = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  fill: string;
  mark: boolean;
};

/**
 * Los rectángulos del dibujo, en el orden en que se pintan. La librería escribe cada rectángulo
 * como `M x y l ancho 0 l 0 alto l -ancho 0 Z` movido con `translate`; una marca de dato lleva
 * además `ecmeta_series_index`. Las demás figuras no se leen aquí.
 */
function drawnPieces(svg: string) {
  const pieces: Array<
    { box: Box } | { text: string; x: number; y: number; fill: string; halo?: string }
  > = [];
  for (const [, tag = "", attributes = "", content = ""] of svg.matchAll(
    /<(path|text)\b([^>]*)>([^<]*)/g,
  )) {
    const moved = /translate\(([-\d.]+)[ ,]([-\d.]+)\)/.exec(attributes);
    const dx = Number(moved?.[1] ?? 0);
    const dy = Number(moved?.[2] ?? 0);
    const fill = /fill="(#[0-9a-f]{6})"/i.exec(attributes)?.[1]?.toLowerCase();
    if (fill === undefined) continue;
    if (tag === "path") {
      const rect = /d="M([-\d.]+) ([-\d.]+)l([-\d.]+) 0l0 ([-\d.]+)l/.exec(attributes);
      if (!rect) continue;
      const left = dx + Number(rect[1]);
      const top = dy + Number(rect[2]);
      const right = left + Number(rect[3]);
      const bottom = top + Number(rect[4]);
      pieces.push({
        box: { left, top, right, bottom, fill, mark: /ecmeta_series_index/.test(attributes) },
      });
    } else if (content.trim() !== "") {
      const y = dy + Number(/ y="([-\d.]+)"/.exec(attributes)?.[1] ?? 0);
      const x = dx + Number(/ x="([-\d.]+)"/.exec(attributes)?.[1] ?? 0);
      const halo = /stroke="(#[0-9a-f]{6})"/i.exec(attributes)?.[1]?.toLowerCase();
      pieces.push({ text: content.trim(), x, y, fill, ...(halo ? { halo } : {}) });
    }
  }
  return pieces;
}

/** Las etiquetas que no llegan a `floor` de contraste con su contorno o con el rectángulo de detrás. */
function unreadable(svg: string, floor: number): string[] {
  const boxes: Box[] = [];
  const found: string[] = [];
  for (const piece of drawnPieces(svg)) {
    if ("box" in piece) {
      boxes.push(piece.box);
      continue;
    }
    const inside = (box: Box) =>
      piece.x >= box.left && piece.x <= box.right && piece.y >= box.top && piece.y <= box.bottom;
    const behind = piece.halo ?? boxes.findLast(inside)?.fill;
    if (behind !== undefined && contrast(piece.fill, behind) < floor - 0.01) {
      found.push(`${piece.text}: ${piece.fill} sobre ${behind}`);
    }
  }
  return found;
}

/** Los fondos de etiqueta (rectángulos del color de la página, sin dato) que tapan una marca entera. */
function covered(svg: string, theme: ChartTheme): string[] {
  const background = toHex(theme.background).toLowerCase();
  const marks: Box[] = [];
  const found: string[] = [];
  for (const piece of drawnPieces(svg)) {
    if (!("box" in piece)) continue;
    const box = piece.box;
    if (box.mark) {
      if (box.fill !== background) marks.push(box);
      continue;
    }
    if (box.fill !== background) continue;
    const hidden = marks.find(
      (mark) =>
        box.left <= mark.left + 1 &&
        box.top <= mark.top + 1 &&
        box.right >= mark.right - 1 &&
        box.bottom >= mark.bottom - 1,
    );
    if (hidden) found.push(`${hidden.fill} en ${hidden.left},${hidden.top}`);
  }
  return found;
}

describe.each(THEME_MODES)("lo que encienden los interruptores, en %s", (mode) => {
  const theme = chartTheme(absurdTheme(), mode);

  it.each(VARIANTS)("%s: todo sale del tema", (_, option) => {
    const frames = drawFrames(theme, option);
    expect(outsiders(theme, frames, option.visualMap !== undefined)).toEqual([]);
  });

  it.each(VARIANTS)("%s: cada etiqueta se lee con el tema de fábrica", (_, option) => {
    expectLabelsRead(chartTheme(factoryTheme, mode), option);
  });

  it.each(VARIANTS.filter(([name]) => name.includes("elegid")))(
    "%s: elegir cambia el dibujo",
    (_, option) => {
      const frames = drawFrames(theme, option);
      expect(frames.selected.map(picture)).not.toEqual(frames.tooltip.map(picture));
    },
  );
});

describe("cambiar de tema con el gráfico dibujado", () => {
  const absurd = absurdTheme();
  /** Sin los identificadores que la librería numera por instancia y por cuadro. */
  const shapes = (svg: string) => painted(svg);

  it.each(CHART_SERIES_TYPES)("%s queda igual que uno nuevo con ese tema", (type) => {
    const settings = {
      option: FIXTURES[type],
      values: MARKED,
      language: "es",
      motion: false,
    } as const;
    const before = chartTheme(factoryTheme, "light");
    const after = chartTheme(absurd, "dark");
    const changed = openChart(null, { ...settings, theme: before }, SVG_SURFACE);
    const old = svgOf(changed.chart);
    changed.handle.setTheme(after);
    const fresh = openChart(null, { ...settings, theme: after }, SVG_SURFACE);
    expect(shapes(svgOf(changed.chart))).toEqual(shapes(svgOf(fresh.chart)));
    expect(shapes(svgOf(changed.chart))).not.toEqual(shapes(old));
    changed.handle.dispose();
    fresh.handle.dispose();
  });
});

describe("cambiar los datos y después el tema", () => {
  it("dibuja los datos nuevos con el tema nuevo", () => {
    const settings = { values: MARKED, language: "es", motion: false } as const;
    const before = chartTheme(factoryTheme, "light");
    const after = chartTheme(absurdTheme(), "dark");
    const changed = openChart(
      null,
      { ...settings, theme: before, option: FIXTURES.line },
      SVG_SURFACE,
    );
    changed.handle.setOption(FIXTURES.pie);
    changed.handle.setTheme(after);
    const fresh = openChart(null, { ...settings, theme: after, option: FIXTURES.pie }, SVG_SURFACE);
    expect(painted(svgOf(changed.chart))).toEqual(painted(svgOf(fresh.chart)));
    expect(svgOf(changed.chart)).toContain(">Cinco<");
    changed.handle.dispose();
    fresh.handle.dispose();
  });
});

describe("la comprobación del dibujo", () => {
  const theme = chartTheme(absurdTheme(), "light");
  const frames = (svg: string): Frames => ({
    rest: svg,
    highlighted: [],
    tooltip: [],
    selected: [],
    hovered: [],
  });

  it("ve un color, una letra, un tamaño y un degradado ajenos", () => {
    const svg =
      '<path d="M0 0L4 4" fill="#010203"></path>' +
      '<text style="font-size:12px;font-family:sans-serif;" fill="rgb(9,8,7)">a</text>' +
      '<stop stop-color="rgb(1,255,1)"></stop>';
    expect(outsiders(theme, frames(svg))).toEqual([
      "rest: color 1,2,3",
      "rest: color 9,8,7",
      "rest: degradado 1,255,1",
      "rest: letra sans-serif",
      "rest: tamaño 12px",
    ]);
  });

  it("no cuenta lo que no se pinta", () => {
    const svg =
      '<clipPath id="c"><path d="M0 0L4 4" fill="#010203"></path></clipPath>' +
      '<path d="M0 7L25 7" fill="#000"></path>' +
      '<path d="M0 0L4 4" fill="rgb(1,2,3)" fill-opacity="0" stroke="#040506" stroke-width="0">';
    expect(outsiders(theme, frames(svg))).toEqual([]);
  });
});
