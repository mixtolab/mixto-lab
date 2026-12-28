/**
 * El contraste de un tema: qué textos no se leen bien sobre su fondo. Sirve a la prueba del tema de
 * fábrica y a la app, que lo muestra antes de aceptar un tema de fábrica nuevo (ADR 0276).
 */
import { THEME_MODES, type ThemeColorToken, type ThemeMode, type ThemeTokens } from "./theme";
import { themeColorToHex } from "./theme-color";

/** El mínimo de WCAG 2.1 (nivel AA) para texto de tamaño normal. */
export const MIN_TEXT_CONTRAST = 4.5;

/**
 * Pares de texto sobre fondo tal como los usa la app:
 * - cada XForeground sobre su X;
 * - el texto principal sobre fondo, superficie y atenuado (cajas de estado en miembros);
 * - el texto atenuado sobre fondo, superficie, atenuado y acento (hover de filas y tarjetas);
 * - los colores semánticos que la app usa como texto (primary, danger, warning, success) sobre
 *   fondo y superficie, más danger y success sobre acento (hover de la lista de conexiones).
 */
export const TEXT_BACKGROUND_PAIRS: ReadonlyArray<readonly [ThemeColorToken, ThemeColorToken]> = [
  ["foreground", "background"],
  ["foreground", "surface"],
  ["foreground", "muted"],
  ["surfaceForeground", "surface"],
  ["mutedForeground", "background"],
  ["mutedForeground", "surface"],
  ["mutedForeground", "muted"],
  ["mutedForeground", "accent"],
  ["primaryForeground", "primary"],
  ["accentForeground", "accent"],
  // La barra lateral: su texto, la sección elegida y lo que dice la persona y el espacio.
  ["surfaceForeground", "sidebar"],
  ["mutedForeground", "sidebar"],
  ["accentForeground", "sidebarActive"],
  ["dangerForeground", "danger"],
  ["primary", "background"],
  ["primary", "surface"],
  ["danger", "background"],
  ["danger", "surface"],
  ["danger", "accent"],
  ["warning", "background"],
  ["warning", "surface"],
  ["success", "background"],
  ["success", "surface"],
  ["success", "accent"],
  // Texto de un gráfico: etiquetas de los ejes sobre la página y sobre una tarjeta, y el aviso.
  ["chartAxisLabel", "background"],
  ["chartAxisLabel", "surface"],
  ["chartTooltipForeground", "chartTooltip"],
];

/** Rojo, verde, azul y opacidad, de 0 a 1. */
type Rgba = readonly [number, number, number, number];

function parts(color: string): Rgba {
  const hex = themeColorToHex(color).slice(1);
  const at = (index: number) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16) / 255;
  return [at(0), at(1), at(2), hex.length === 8 ? at(3) : 1];
}

/** `top` pintado sobre `under`, que es opaco. */
function over(top: Rgba, under: Rgba): Rgba {
  const alpha = top[3];
  const mix = (a: number, b: number) => a * alpha + b * (1 - alpha);
  return [mix(top[0], under[0]), mix(top[1], under[1]), mix(top[2], under[2]), 1];
}

/** Luminancia relativa según WCAG 2.1 (sRGB, IEC 61966-2-1) de un color opaco. */
function luminance([r, g, b]: Rgba): number {
  const linear = (srgb: number) =>
    srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/**
 * Razón de contraste WCAG de un texto sobre un fondo (entre 1 y 21). Un fondo con transparencia se
 * mide sobre `page`, el de la pantalla, y un texto con transparencia, sobre su fondo. `null` si no se
 * puede saber: el de la pantalla también es transparente, y lo que hay debajo lo pone el navegador.
 */
export function contrastRatio(text: string, background: string, page = background): number | null {
  let under = parts(background);
  if (under[3] < 1) {
    const pageColor = parts(page);
    if (pageColor[3] < 1) return null;
    under = over(under, pageColor);
  }
  const a = luminance(over(parts(text), under));
  const b = luminance(under);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export interface PairContrast {
  mode: ThemeMode;
  text: ThemeColorToken;
  background: ThemeColorToken;
  /** La razón de contraste, o `null` si no se puede medir (ver `contrastRatio`). */
  ratio: number | null;
}

/** El contraste de cada par de texto y fondo de un tema, en los dos modos y siempre en el mismo orden. */
export function themeContrast(tokens: ThemeTokens): PairContrast[] {
  return THEME_MODES.flatMap((mode) =>
    TEXT_BACKGROUND_PAIRS.map(([text, background]) => {
      const colors = tokens[mode];
      const ratio = contrastRatio(colors[text], colors[background], colors.background);
      return { mode, text, background, ratio };
    }),
  );
}

/** Si un par se lee bien. Uno que no se puede medir no se da por bueno. */
export const isReadable = ({ ratio }: Pick<PairContrast, "ratio">): boolean =>
  ratio !== null && ratio >= MIN_TEXT_CONTRAST;
