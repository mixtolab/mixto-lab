/**
 * The color of each value (ADR 0396). Whoever builds the page says what it means: the higher the
 * stronger, each one by its side of a value, or only what goes past a value. What is low hardly
 * weighs, so that what is high is seen first.
 */
import { type ChartTheme, contrastRatio, mixThemeColors } from "@mixto/core";
import { ACCENTS, TONES, type Tone } from "@mixto/widgets-kit/choices";
import { toDecimals } from "@mixto/widgets-kit/columns";
import type { HeatmapOptions, Paint, Side } from "./options";
import type { Reading } from "./read";

/** The ways of each color a scale may have, from those of the theme. */
export interface Palette {
  /** From what hardly weighs to the strongest. */
  readonly more: Readonly<Record<Tone, readonly string[]>>;
  /** What is neither on one side nor on the other, and the way from it to each color. */
  readonly calm: string;
  readonly away: Readonly<Record<Tone, readonly string[]>>;
}

const SOFT = 0.38;
const CALM = 0.045;
/** How much of an accent there is in its soft shade: the theme only says the strong one. */
const HALF = 0.5;
/** What is higher than most weighs a bit less than its share: the highest stands out. */
const CURVE = 1.15;
/** What has just gone past the limit is already told apart from what has not. */
const FIRST = 0.22;

export function paletteOf({
  sequential,
  diverging,
  categorical,
  background,
  text,
}: Pick<ChartTheme, "sequential" | "diverging" | "categorical" | "background" | "text">): Palette {
  const [first = text, second = first, third = second, , last = third] = sequential;
  const [low = text, softLow = low, , softHigh = text, high = softHigh] = diverging;
  const calm = mixThemeColors(background, text, CALM);
  const shades = (tone: Tone): readonly [soft: string, strong: string] => {
    if (tone === "scale") return [second, last];
    if (tone === "low") return [softLow, low];
    if (tone === "high") return [softHigh, high];
    const color = categorical[ACCENTS.indexOf(tone)] ?? last;
    return [mixThemeColors(background, color, HALF), color];
  };
  const each = (way: (soft: string, strong: string) => readonly string[]) =>
    Object.fromEntries(TONES.map((tone) => [tone, way(...shades(tone))])) as Palette["more"];
  const paler = (color: string) => mixThemeColors(background, color, SOFT);
  return {
    more: {
      ...each((soft, strong) => [
        paler(soft),
        soft,
        ...[1 / 3, 2 / 3].map((part) => mixThemeColors(soft, strong, part)),
        strong,
      ]),
      // The theme says every step of this one.
      scale: [paler(first), first, second, third, last],
    },
    calm,
    away: each((soft, strong) => [calm, soft, strong]),
  };
}

/** The color at a part (0 to 1) of the way through several. */
export function along(colors: readonly string[], part: number): string {
  const place = Math.min(1, Math.max(0, part)) * (colors.length - 1);
  const at = Math.min(colors.length - 2, Math.floor(place));
  const from = colors[Math.max(0, at)] ?? "";
  return mixThemeColors(from, colors[at + 1] ?? from, place - at);
}

export interface Scale {
  readonly paint: Exclude<Paint, "auto">;
  /** Each row goes from its lowest to its highest: the scale has no values that hold for all. */
  readonly own: boolean;
  readonly from: number;
  readonly to: number;
  /** The value that tells the sides apart; `null`, there are no sides. */
  readonly limit: number | null;
  /** On which side of it is what goes past it. */
  readonly past: Side;
  /** The way of the color, when it says how high each one is; `null`, it says something else. */
  readonly ramp: readonly string[] | null;
  /** The color of a value; that of a cell, in its row. */
  readonly of: (value: number, row?: number) => string;
  /** Whether it is on the side that is counted: what is painted, or what is under. */
  readonly isOut: (value: number) => boolean;
  /** Where it goes in the scale, from 0 to 1. */
  readonly place: (value: number) => number;
  /** The colors of the scale, from one end to the other. */
  readonly strip: readonly string[];
}

const STRIP = 32;

/** A round number near one, as precise as the distance between the ends asks for. */
function roundNear(value: number, span: number): number {
  const power = Math.floor(Math.log10(span / 10 || 1));
  const step = 10 ** power;
  return toDecimals(Math.round(value / step) * step, -power);
}

/** The limit, if nobody said it: zero if there is something on both sides, and if not the average. */
function limitOf({ cells, low, high, whole }: Reading, kindAverage: boolean): number {
  const [from, to] = [low?.value ?? 0, high?.value ?? 0];
  if (from < 0 && to > 0) return 0;
  const average =
    kindAverage && whole !== null
      ? whole
      : cells.reduce((sum, { value }) => sum + value, 0) / Math.max(1, cells.length);
  return roundNear(average, to - from);
}

export function scaleOf(
  reading: Reading,
  chosen: Pick<
    HeatmapOptions,
    | "paint"
    | "against"
    | "scaleFrom"
    | "limit"
    | "painted"
    | "color"
    | "paintedColor"
    | "underColor"
    | "overColor"
  >,
  palette: Palette,
): Scale {
  const [low, high] = [reading.low?.value ?? 0, reading.high?.value ?? 0];
  const paint =
    chosen.paint !== "auto"
      ? chosen.paint
      : low < 0 && high > 0 && chosen.against === "map"
        ? "sides"
        : "more";
  const strip = (colorAt: (part: number) => string) =>
    Array.from({ length: STRIP }, (_, at) => colorAt(at / (STRIP - 1)));

  if (paint === "more") {
    const own = chosen.against === "row";
    // From zero only if zero stays inside or below: with everything negative, zero is the top end.
    const zero = chosen.scaleFrom === "zero" && !own;
    const [from, to] = zero ? [Math.min(0, low), Math.max(0, high)] : [low, high];
    const part = (value: number, start: number, end: number) =>
      end > start ? Math.min(1, Math.max(0, (value - start) / (end - start))) : 0.5;
    const ramp = palette.more[chosen.color];
    const shade = (share: number) => along(ramp, share ** CURVE);
    return {
      paint,
      own,
      from,
      to,
      limit: null,
      past: "under",
      ramp,
      of: (value, row) => {
        if (!own) return shade(part(value, from, to));
        const ends = row === undefined ? undefined : reading.rows[row];
        // What is not of one row has no other to be compared with.
        if (!ends?.low || !ends.high) return palette.calm;
        return shade(part(value, ends.low.value, ends.high.value));
      },
      isOut: () => false,
      place: (value) => part(value, from, to),
      strip: strip(shade),
    };
  }

  // By the data, it is the data that says which value: one chosen before for another way of painting
  // is not on screen to be changed.
  const asked = chosen.paint === "auto" ? null : chosen.limit;
  const limit = asked ?? limitOf(reading, reading.kind === "average");
  const [from, to] = [Math.min(low, limit), Math.max(high, limit)];
  const span = to - from || 1;
  const under = paint === "sides" || chosen.painted === "under";
  const isOut = (value: number) => (under ? value < limit : value > limit);
  const furthest = Math.max(limit - from, to - limit) || 1;
  const reach = (under ? limit - from : to - limit) || 1;
  const of = (value: number) => {
    const gap = Math.abs(value - limit);
    if (paint === "sides") {
      return along(
        palette.away[value < limit ? chosen.underColor : chosen.overColor],
        gap / furthest,
      );
    }
    return isOut(value)
      ? along(palette.away[chosen.paintedColor], FIRST + (1 - FIRST) * (gap / reach))
      : palette.calm;
  };
  return {
    paint,
    own: false,
    from,
    to,
    limit,
    past: under ? "under" : "over",
    ramp: null,
    of,
    isOut,
    place: (value) => Math.min(1, Math.max(0, (value - from) / span)),
    strip: strip((part) => of(from + part * span)),
  };
}

/** With which of the two inks of the theme a figure is read better over a color. */
export function inkOver({ text, background }: Pick<ChartTheme, "text" | "background">) {
  const known = new Map<string, "text" | "background">();
  return (fill: string): "text" | "background" => {
    const before = known.get(fill);
    if (before) return before;
    const better =
      (contrastRatio(text, fill) ?? 0) >= (contrastRatio(background, fill) ?? 0)
        ? "text"
        : "background";
    known.set(fill, better);
    return better;
  };
}
