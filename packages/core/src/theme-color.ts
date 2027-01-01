/** Reading a theme color: hexadecimal or `oklch()`, the two it admits (`colorSchema`). */

const OKLCH = /^oklch\(\s*([\d.]+%?)\s+([\d.]+%?)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/;

const fraction = (text: string) =>
  text.endsWith("%") ? Number(text.slice(0, -1)) / 100 : Number(text);

/** Chroma as a percentage is over 0.4 (CSS Color 4). */
const chromaOf = (text: string) => (text.endsWith("%") ? fraction(text) * 0.4 : Number(text));

const clamp = (value: number) => Math.min(1, Math.max(0, value));

const channel = (linear: number) => {
  const encoded = linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
  return Math.round(clamp(encoded) * 255);
};

const hex2 = (value: number) => value.toString(16).padStart(2, "0");

/**
 * A theme color as `#rrggbb` or `#rrggbbaa`, in lowercase. An `oklch()` outside the sRGB gamut is
 * clipped channel by channel.
 */
export function themeColorToHex(color: string): string {
  const found = OKLCH.exec(color);
  if (!found) {
    const body = color.slice(1).toLowerCase();
    return body.length === 3 ? `#${[...body].map((c) => c + c).join("")}` : `#${body}`;
  }
  const [, lightness = "0", chroma = "0", hue = "0", alpha] = found;
  const L = fraction(lightness);
  const a = chromaOf(chroma) * Math.cos((Number(hue) * Math.PI) / 180);
  const b = chromaOf(chroma) * Math.sin((Number(hue) * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((value) => hex2(channel(value)));
  const tail = alpha === undefined ? "" : hex2(Math.round(clamp(fraction(alpha)) * 255));
  return `#${rgb.join("")}${tail}`;
}

/**
 * A color between two of the theme, as `#rrggbb`: `share` says how much of the second one it has,
 * from 0 to 1. Their opacity is not looked at: what is mixed here is painted on nothing.
 */
export function mixThemeColors(from: string, to: string, share: number): string {
  const [a, b] = [themeColorToHex(from), themeColorToHex(to)];
  const part = clamp(share);
  const rgb = [1, 3, 5].map((at) => {
    const [one, other] = [a, b].map((color) => Number.parseInt(color.slice(at, at + 2), 16));
    return hex2(Math.round((one ?? 0) * (1 - part) + (other ?? 0) * part));
  });
  return `#${rgb.join("")}`;
}
