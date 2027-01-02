/** The outlines of what a widget draws without the chart library, in pixels (ADR 0367). */

export interface Place {
  readonly x: number;
  readonly y: number;
}

/** A drawing coordinate, to two decimals. It is not a number that is shown: it goes to the stroke. */
export const coordinate = (n: number): string => String(Math.round(n * 100) / 100);
export const placed = ({ x, y }: Place): string => `${coordinate(x)} ${coordinate(y)}`;

export const lineOf = (places: readonly Place[]): string =>
  places.length === 0 ? "" : `M${places.map(placed).join("L")}`;
export const areaOf = (places: readonly Place[]): string =>
  places.length < 3 ? "" : `${lineOf(places)}Z`;

/** A stretch of a bar, with the corners of its ends round or not. */
export function stretch(
  from: number,
  to: number,
  top: number,
  bottom: number,
  { left = 0, right = 0 }: { readonly left?: number; readonly right?: number } = {},
): string {
  const most = Math.max(0, to - from) / 2;
  if (most === 0) return "";
  const [l, r] = [Math.min(left, most), Math.min(right, most)];
  const corner = (radius: number, x: number, y: number) =>
    radius > 0
      ? `A${coordinate(radius)} ${coordinate(radius)} 0 0 1 ${coordinate(x)} ${coordinate(y)}`
      : "";
  return [
    `M${coordinate(from + l)} ${coordinate(top)}`,
    `H${coordinate(to - r)}`,
    corner(r, to, top + r),
    `V${coordinate(bottom - r)}`,
    corner(r, to - r, bottom),
    `H${coordinate(from + l)}`,
    corner(l, from, bottom - l),
    `V${coordinate(top + l)}`,
    corner(l, from + l, top),
    "Z",
  ].join("");
}

/** One that stands, or a rectangle, with the corners of its ends round or not. */
export function block(
  left: number,
  right: number,
  from: number,
  to: number,
  { top = 0, bottom = 0 }: { readonly top?: number; readonly bottom?: number } = {},
): string {
  const most = Math.min(right - left, to - from) / 2;
  if (most <= 0) return "";
  const [t, b] = [Math.min(top, most), Math.min(bottom, most)];
  const corner = (radius: number, x: number, y: number) =>
    radius > 0
      ? `A${coordinate(radius)} ${coordinate(radius)} 0 0 1 ${coordinate(x)} ${coordinate(y)}`
      : "";
  return [
    `M${coordinate(left + t)} ${coordinate(from)}`,
    `H${coordinate(right - t)}`,
    corner(t, right, from + t),
    `V${coordinate(to - b)}`,
    corner(b, right - b, to),
    `H${coordinate(left + b)}`,
    corner(b, left, to - b),
    `V${coordinate(from + t)}`,
    corner(t, left + t, from),
    "Z",
  ].join("");
}
