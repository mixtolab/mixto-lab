/**
 * How the parts of a chart arrive (ADR 0302 and 0305), each kind along the axis it is read by:
 *
 * - **bars** open from their base toward their tip, one after the other: from left to right if they
 *   stand, from top to bottom if they lie. A stack opens as one bar, not each part on its own.
 * - **a ring** closes clockwise in a single turn, so that the parts are read in their order.
 * - **the cells of a heat map** come from left to right.
 *
 * The library moves every part at once and each at its own pace. Here they are left as they end up,
 * and one clock says how much of each is seen. What a part has written on it comes with it.
 */
import type { Drawing } from "./lib";
import { dot } from "./lib";

interface Shape {
  x: number;
  y: number;
  width: number;
  height: number;
  startAngle: number;
  endAngle: number;
}
interface Written {
  style: { opacity?: number | undefined };
  attr(what: { style: { opacity: number | undefined } }): unknown;
}
/** A part as the library keeps it. */
export interface PartElement {
  readonly shape?: Partial<Shape>;
  readonly style?: { opacity?: number | undefined };
  attr(what: object): unknown;
  getTextContent?(): Written | null | undefined;
  stopAnimation(scope: undefined, atItsEnd: boolean): unknown;
}
interface PartsData {
  count(): number;
  getItemGraphicEl(index: number): PartElement | null | undefined;
}
/** What is used of the library's model. */
export interface UnfoldModels {
  eachSeries(
    each: (series: {
      readonly subType: string;
      readonly id: string;
      get(key: "stack"): unknown;
      getBaseAxis?(): { isHorizontal(): boolean } | undefined;
      getData(): PartsData;
    }) => void,
  ): void;
}

export interface UnfoldMotion {
  /** In milliseconds. */
  readonly duration: number;
  /** A CSS `cubic-bezier(…)`. */
  readonly easing: string;
}

const KINDS = ["bar", "pie", "heatmap"];
/** Of the whole time, how much goes in waiting for the turn; the rest is each part's own. */
const WAIT = 0.35;
/** What is written on a part begins to be seen when this much of the part is. */
const WRITTEN_FROM = 0.6;

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** The curve of a CSS `cubic-bezier(…)`; another text goes straight. */
export function curveOf(easing: string): (time: number) => number {
  const [x1, y1, x2, y2] = (easing.match(/-?[\d.]+/g) ?? []).map(Number);
  if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) return clamp;
  const at = (a: number, b: number, s: number) =>
    3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s * s * b + s ** 3;
  return (time) => {
    if (time <= 0) return 0;
    if (time >= 1) return 1;
    let [low, high] = [0, 1];
    for (let step = 0; step < 24; step += 1) {
      const middle = (low + high) / 2;
      if (at(x1, x2, middle) < time) low = middle;
      else high = middle;
    }
    return at(y1, y2, (low + high) / 2);
  };
}

/** A part that knows how to be seen up to a moment (0 to 1 of the whole time). */
interface Part {
  readonly element: PartElement;
  show(time: number): void;
  /** As the library left it. */
  restore(): void;
}

function writtenOn(element: PartElement) {
  const text = element.getTextContent?.();
  const before = text?.style.opacity;
  return {
    show: (share: number) => {
      const seen = clamp((share - WRITTEN_FROM) / (1 - WRITTEN_FROM));
      text?.attr({ style: { opacity: (before ?? 1) * seen } });
    },
    restore: () => text?.attr({ style: { opacity: before } }),
  };
}

const elementsOf = (data: PartsData): PartElement[] =>
  Array.from({ length: data.count() }, (_, index) => data.getItemGraphicEl(index)).filter(
    (one): one is PartElement => one !== null && one !== undefined,
  );

interface Bar {
  readonly element: PartElement;
  /** The bar it belongs to: its own, or that of its stack on its side of the axis. */
  readonly whole: string;
  readonly lying: boolean;
  readonly from: number;
  readonly size: number;
  /** Where it goes in the reading order. */
  readonly place: number;
}

function barParts(bars: readonly Bar[], curve: (time: number) => number): Part[] {
  const wholes = new Map<string, { from: number; to: number }>();
  let [first, last] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const { whole, from, size, place } of bars) {
    const known = wholes.get(whole) ?? { from, to: from };
    const nearer = size < 0 ? Math.max(known.from, from) : Math.min(known.from, from);
    const further = size < 0 ? Math.min(known.to, from + size) : Math.max(known.to, from + size);
    wholes.set(whole, { from: nearer, to: further });
    first = Math.min(first, place);
    last = Math.max(last, place);
  }
  return bars.map(({ element, whole, lying, from, size, place }) => {
    const { from: base = from, to: tip = from + size } = wholes.get(whole) ?? {};
    const turn = last > first ? ((place - first) / (last - first)) * WAIT : 0;
    const text = writtenOn(element);
    const draw = (now: number) => element.attr({ shape: lying ? { width: now } : { height: now } });
    return {
      element,
      show: (time) => {
        const edge = base + (tip - base) * curve(clamp((time - turn) / (1 - WAIT)));
        const share = size === 0 ? 1 : clamp((edge - from) / size);
        draw(size * share);
        text.show(share);
      },
      restore: () => {
        draw(size);
        text.restore();
      },
    };
  });
}

function ringParts(elements: readonly PartElement[], curve: (time: number) => number): Part[] {
  const turns = elements.map(({ shape }) =>
    Math.abs((shape?.endAngle ?? 0) - (shape?.startAngle ?? 0)),
  );
  const whole = turns.reduce((sum, one) => sum + one, 0);
  let before = 0;
  return elements.map((element, index) => {
    const start = before;
    const own = turns[index] ?? 0;
    before += own;
    const from = element.shape?.startAngle ?? 0;
    const to = element.shape?.endAngle ?? 0;
    const text = writtenOn(element);
    return {
      element,
      show: (time) => {
        const share = own === 0 ? 1 : clamp((whole * curve(time) - start) / own);
        element.attr({ ignore: share === 0, shape: { endAngle: from + (to - from) * share } });
        text.show(share);
      },
      restore: () => {
        element.attr({ ignore: false, shape: { endAngle: to } });
        text.restore();
      },
    };
  });
}

function cellParts(elements: readonly PartElement[]): Part[] {
  const places = elements.map(({ shape }) => shape?.x ?? 0);
  const first = Math.min(...places);
  const wide = Math.max(...places) - first;
  return elements.map((element, index) => {
    const turn = wide > 0 ? (((places[index] ?? first) - first) / wide) * (1 - WAIT) : 0;
    const before = element.style?.opacity;
    const text = writtenOn(element);
    return {
      element,
      show: (time) => {
        const share = clamp((time - turn) / WAIT);
        element.attr({ style: { opacity: (before ?? 1) * share } });
        text.show(share);
      },
      restore: () => {
        element.attr({ style: { opacity: before } });
        text.restore();
      },
    };
  });
}

function partsOf(models: UnfoldModels, curve: (time: number) => number): Part[] {
  const bars: Bar[] = [];
  const others: Part[] = [];
  models.eachSeries((series) => {
    if (!KINDS.includes(series.subType)) return;
    const elements = elementsOf(series.getData());
    for (const element of elements) element.stopAnimation(undefined, true);
    if (series.subType === "pie") others.push(...ringParts(elements, curve));
    if (series.subType === "heatmap") others.push(...cellParts(elements));
    if (series.subType !== "bar") return;
    const lying = series.getBaseAxis?.()?.isHorizontal() === false;
    const stack = series.get("stack");
    for (const element of elements) {
      const { x, y, width, height } = element.shape ?? {};
      // On a round axis a bar is another shape: it is left to the library.
      if (x === undefined || y === undefined) continue;
      if (width === undefined || height === undefined) continue;
      const [from, size, side, thick] = lying ? [x, width, y, height] : [y, height, x, width];
      const place = side + thick / 2;
      const own = typeof stack === "string" ? stack : series.id;
      const whole = `${own}\u0000${Math.round(place)}\u0000${size < 0}`;
      bars.push({ element, whole, lying, from, size, place });
    }
  });
  return [...barParts(bars, curve), ...others];
}

export interface Unfolding {
  /** The library drew again in the middle: its parts go back to where the clock goes. */
  again(): void;
  /** Leaves every part as it ends up. */
  finish(): void;
}

/** `null` if the chart has no part that arrives this way. */
export function unfold(
  models: UnfoldModels,
  drawing: Drawing,
  motion: UnfoldMotion,
): Unfolding | null {
  const curve = curveOf(motion.easing);
  const parts = partsOf(models, curve);
  if (parts.length === 0) return null;
  let going = true;
  // A point that is never seen carries the clock of the drawing: it stops with the chart.
  const clock = dot(0, {});
  clock.attr({ x: 0, ignore: true });
  const show = () => {
    for (const part of parts) part.show(clock.x);
  };
  const finish = () => {
    if (!going) return;
    going = false;
    clock.stopAnimation();
    drawing.remove(clock);
    for (const part of parts) part.restore();
  };
  drawing.add(clock);
  show();
  clock.animateTo(
    { x: 1 },
    { duration: motion.duration, easing: "linear", during: show, done: finish },
  );
  return {
    again: () => {
      if (!going) return;
      for (const { element } of parts) element.stopAnimation(undefined, true);
      show();
    },
    finish,
  };
}
