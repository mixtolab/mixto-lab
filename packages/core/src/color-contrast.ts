/** How well one color is read over another. Apart from the theme, like `chart-theme.ts`. */
import { themeColorToHex } from "./theme-color";

/** Red, green, blue and opacity, from 0 to 1. */
type Rgba = readonly [number, number, number, number];

function parts(color: string): Rgba {
  const hex = themeColorToHex(color).slice(1);
  const at = (index: number) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16) / 255;
  return [at(0), at(1), at(2), hex.length === 8 ? at(3) : 1];
}

/** `top` painted over `under`, which is opaque. */
function over(top: Rgba, under: Rgba): Rgba {
  const alpha = top[3];
  const mix = (a: number, b: number) => a * alpha + b * (1 - alpha);
  return [mix(top[0], under[0]), mix(top[1], under[1]), mix(top[2], under[2]), 1];
}

/** Relative luminance according to WCAG 2.1 (sRGB, IEC 61966-2-1) of an opaque color. */
function luminance([r, g, b]: Rgba): number {
  const linear = (srgb: number) =>
    srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/**
 * WCAG contrast ratio of a text over a background (between 1 and 21). A background with transparency
 * is measured over `page`, the screen's, and a text with transparency, over its background. `null` if
 * it cannot be known: the screen's is also transparent, and what is underneath is put by the browser.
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
