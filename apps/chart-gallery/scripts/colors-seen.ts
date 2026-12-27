/** Junta los colores de un dibujo vectorial y dice cuáles no salen de los tokens. */
import type { Page } from "@playwright/test";
import type { ChartTokens } from "../src/tokens";

/** Los colores pintados dentro de `selector` (atributos y estilo calculado), con dónde aparecen. */
export function colorsIn(page: Page, selector: string) {
  return page.evaluate((query) => {
    const found = new Map<string, string>();
    for (const root of document.querySelectorAll(query)) {
      for (const element of [root, ...root.querySelectorAll("*")]) {
        // De las definiciones solo pintan los extremos de una escala y la sombra de un filtro.
        const painted = /^(stop|feDropShadow|feFlood)$/.test(element.tagName);
        if (element.closest("defs") && !painted) continue;
        const style = getComputedStyle(element);
        const svg = element instanceof SVGElement;
        const where = element.tagName.toLowerCase();
        const values: Array<[string, string]> = [];
        const hasText = [...element.childNodes].some(
          (n) => n.nodeType === 3 && n.textContent?.trim(),
        );
        if (svg) {
          // Un trazo recto no tiene área: su relleno no se pinta.
          const box = element instanceof SVGGraphicsElement ? element.getBBox() : null;
          const flat = box !== null && (box.width === 0 || box.height === 0);
          const shape = /^(path|rect|circle|ellipse|line|polyline|polygon|text|tspan)$/.test(where);
          if (shape && style.opacity !== "0") {
            if (style.fillOpacity !== "0" && where !== "line" && !flat)
              values.push(["fill", style.fill]);
            if (style.strokeOpacity !== "0" && style.strokeWidth !== "0px") {
              values.push(["stroke", style.stroke]);
            }
          }
          if (where === "stop") values.push(["stop", style.stopColor]);
          if (where === "fedropshadow" || where === "feflood") {
            values.push(["shadow", style.floodColor]);
          }
        } else {
          if (hasText) values.push(["color", style.color]);
          values.push(["background", style.backgroundColor]);
          if (style.borderTopWidth !== "0px") values.push(["border", style.borderTopColor]);
        }
        for (const [property, value] of values) {
          if (value === "none" || value.startsWith("url(")) continue;
          found.set(value, found.get(value) ?? `${where} ${property}`);
        }
      }
    }
    return [...found];
  }, selector);
}

function parse(color: string): [number, number, number, number] | null {
  const rgb = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(color);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), Number(rgb[4] ?? 1)];
  return null;
}

const ofHex = (hex: string): [number, number, number] => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];

/**
 * Un color sale del tema si es el de un token (con cualquier transparencia) o un punto de la
 * escala continua tal como la mezcla la librería (`ramp`).
 */
export function outsideTheme(color: string, tokens: ChartTokens, ramp: string[] = []): boolean {
  const parsed = parse(color);
  if (!parsed) return true;
  const [r, g, b, alpha] = parsed;
  if (alpha === 0) return false;
  const near = (other: number[]) =>
    [r, g, b].every((value, i) => Math.abs(value - (other[i] ?? -99)) <= 2);
  const flat = [
    tokens.background,
    tokens.surface,
    tokens.text,
    tokens.mutedText,
    tokens.axis,
    tokens.grid,
    tokens.tooltipBackground,
    tokens.tooltipText,
    tokens.tooltipBorder,
    tokens.focus,
    ...tokens.categorical,
    ...tokens.sequential,
  ].map(ofHex);
  if (flat.some(near)) return false;
  return !ramp.some((step) => {
    const other = parse(step);
    return near(other ? other.slice(0, 3) : ofHex(step));
  });
}
