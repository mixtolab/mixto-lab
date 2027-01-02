/**
 * What the scene of the public screens is made of, apart from how it is drawn: where the arches go,
 * how tall each one is at a given moment and where the light comes from (ADR 0355). No figure here
 * is a piece of data: the heights are made up, so that nobody takes them for theirs.
 */

/** The most arches there can be. The shader keeps this many heights. */
export const ARCHES = 12;

export interface Room {
  /** Of the canvas, in CSS pixels. */
  width: number;
  height: number;
  /** The form is beside the arches (`true`) or above them. */
  beside: boolean;
  /** Where the form ends, in CSS pixels from the left. Only counts when it is beside. */
  formEnd: number;
}

export interface Scene {
  /** The distance between two arches, in CSS pixels. */
  unit: number;
  /** From the bottom of the canvas to where the wall meets the floor. */
  floor: number;
  /** The middle of the first arch, and where whoever looks stands. */
  first: number;
  eye: number;
  /** The bare wall of the form ends at `clear[0]`; the first arch begins at `clear[1]`. */
  clear: [number, number];
  count: number;
  /** The shortest and the tallest an arch can be, in units. */
  low: number;
  high: number;
}

/** Half the width of an arch, in units: the 30 to 20 of the logo. */
const HALF = 0.3;
/** With the form above, the wall comes out of the page from this part of the height upwards. */
export const FADE = 0.8;
/** What is left between the form and the first arch, at least. */
const GAP = 88;

const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function sceneFor({ width, height, beside, formEnd }: Room): Scene {
  const from = beside ? Math.max(formEnd + GAP, width * 0.41) : -10;
  // In a very wide and low window they are set apart, so that the last one reaches the edge.
  const widest = (width - from) / (ARCHES - 0.2);
  const unit = beside
    ? Math.max(112, Math.min(width * 0.124, height * 0.205), widest)
    : Math.max(64, Math.min(width / 5.2, height * 0.3), widest);
  const floor = height * (beside ? 0.27 : 0.36);
  const first = from + unit / 2;
  return {
    unit,
    floor,
    first,
    eye: beside ? from + unit * 1.2 : width / 2,
    clear: beside ? [formEnd, first - unit * HALF] : [-2, -1],
    count: between(Math.ceil((width - from) / unit + 0.2), 1, ARCHES),
    low: 0.75,
    high: beside
      ? Math.max(1, Math.min(3.9, (height - floor) / unit - 0.35))
      : Math.max(1, Math.min(2.6, (height * FADE - floor) / unit)),
  };
}

/** From 0 to 1 without a jump at either end. */
export function glide(value: number): number {
  const v = between(value, 0, 1);
  return v * v * v * (v * (6 * v - 15) + 10);
}

const random = (seed: number) => {
  const wave = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return wave - Math.floor(wave);
};

/** Seconds each arch rests between one height and the next, and what it takes to get there. */
const REST = 7.5;
const MOVE = 3.2;

/** How tall each arch is, in units. They take turns: not all of them move at once. */
export function heightsAt(time: number, { count, low, high }: Scene): number[] {
  return Array.from({ length: ARCHES }, (_, arch) => {
    const turn = (time + arch * 3.7) / REST;
    const rest = Math.floor(turn);
    const slope = Math.min(1, arch / Math.max(1, count - 1));
    const height = (step: number) =>
      low + (high - low) * (0.42 * slope + 0.58 * random(step * 13 + arch * 7));
    const from = height(rest);
    return from + (height(rest + 1) - from) * glide(((turn - rest) * REST) / MOVE);
  });
}

/** How much the light moves sideways and up for each unit it comes closer to the wall. */
export function sunAt(time: number, lean: { x: number; y: number }): [number, number] {
  return [
    -0.1 + 0.24 * Math.sin(time * 0.13) - 0.28 * lean.x,
    0.74 + 0.1 * Math.sin(time * 0.09 + 1) - 0.16 * lean.y,
  ];
}

export type Rgb = [number, number, number];

/** The amount of light of a color written from 0 to 255. */
export function toLight([r, g, b]: Rgb): Rgb {
  const light = (value: number) => {
    const v = value / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return [light(r), light(g), light(b)];
}

const brightness = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * Whether the wall is dark. It is asked of the color and not of the mode: a theme can have a dark
 * background in both.
 */
export function isNight([r, g, b]: Rgb): boolean {
  return brightness([r, g, b]) < 0.18;
}

/** The light the sky gives to the glass where it is seen as it is, neither burnt nor in the dark. */
export const EVEN = 1.116;

/**
 * What the glass lets through for its color to be the one of the theme. The picture is exposed like
 * film (`1 - exp(-light)`), so the color is asked for the other way round: a dark green gives dark
 * green glass, and with ink the arches are black.
 *
 * At night the glass is what lights the room: it keeps its tone, and a color that already shines a
 * lot, such as white, gives less so that the arches do not burn.
 */
export function glassOf(color: Rgb, night: boolean): Rgb {
  const light = color.map((value) => -Math.log(1 - Math.min(0.98, value)));
  const most = Math.max(...light, 0.001);
  const pure = (channel: number) => ((light[channel] ?? 0) / most) ** (night ? 1.21 : 1.145);
  const tone: Rgb = [pure(0), pure(1), pure(2)];
  const strength = night
    ? between(Math.sqrt(most / 1.73), 0.5, 1.1) * (brightness(tone) / 0.157) ** -0.25
    : most / EVEN;
  return [tone[0] * strength, tone[1] * strength, tone[2] * strength];
}
