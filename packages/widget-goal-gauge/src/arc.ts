/**
 * The gauge arc: a semicircle that takes its whole box, of `GAUGE_WIDTH` by `GAUGE_HEIGHT`. The box
 * is not pixels: the drawing grows with its cell and the strokes keep their thickness
 * (`vector-effect`), so the arc passes right along the edge of the box.
 */
export const GAUGE_WIDTH = 100;
export const GAUGE_HEIGHT = 50;
const CENTER_X = 50;
const CENTER_Y = 50;
const RADIUS = 50;

/**
 * A drawing coordinate, to two decimals. It is not a number that is shown: it goes to the stroke.
 */
const at = (n: number) => String(Math.round(n * 100) / 100);

/**
 * The stroke of the semicircle filled up to `fraction` (from 0 to 1; what is outside is clipped).
 * It never goes past a semicircle, so the arc is never the long one. With 0 there is no stroke: a
 * zero-length arc does not draw well.
 */
export function arcPath(fraction: number): string {
  const filled = Math.min(Math.max(fraction, 0), 1);
  if (filled === 0) return "";
  const x = CENTER_X - RADIUS * Math.cos(Math.PI * filled);
  const y = CENTER_Y - RADIUS * Math.sin(Math.PI * filled);
  return `M${at(CENTER_X - RADIUS)} ${at(CENTER_Y)} A${RADIUS} ${RADIUS} 0 0 1 ${at(x)} ${at(y)}`;
}

/** The whole semicircle, the background it fills over. */
export const TRACK_PATH = arcPath(1);
