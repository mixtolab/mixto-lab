/**
 * How the content of a cell and of a screen arrives (ADR 0302 and 0305): what each piece is, and
 * when its turn comes. A piece only says what it is with `data-enter`; when each one goes is here,
 * and how long the interface takes to answer (a menu, a tab) is in the theme (`durationScale`).
 *
 * - `panel`: a block of a screen: it rises and appears. The first ones, one after the other.
 * - `figure`: counts up to its value without moving what is beside it.
 * - `column`: what has a place across the cell; it arrives when the uncovering line passes by. With
 *   `data-enter-at` (0 to 1) it says its place itself: that of its part in a ring, for example.
 * - `line`: a drawing that is uncovered from left to right.
 * - `tip`: the point at the end of a line; it bounces once, when the line gets there.
 * - `bar`: grows from the left.
 * - `row`: one line of a list, one after the other.
 *
 * It is done with the browser's own animations, never with a `style` attribute (the content policy
 * blocks it, ADR 0058): on finishing, nothing is left on the element. The final value is in the page
 * from the start; the count is drawn over it.
 */
import { durationScale, easingScale } from "@mixto/core/motion";
import { createContext } from "react";
import { toNumber } from "./numbers";

/** The cell opens, or it was already open and only its data changed. */
export type EntranceKind = "open" | "data";

/** Brakes on arriving. The chart layer uses the same one for its lines. */
export const ENTRANCE_EASING = `cubic-bezier(${easingScale.arrive.join(",")})`;
/** Goes past its place and comes back. Only for the point at the end of a line. */
const BOUNCE_EASING = "cubic-bezier(0.34,1.56,0.64,1)";

/** How long the uncovering of a line lasts, in milliseconds. */
const DRAW: Readonly<Record<EntranceKind, number>> = { open: 800, data: 600 };
const RISE = { opacity: 0, transform: "translateY(8px)" };
/** Of the rows that scroll: they are placed by their height, so none is ever out of its place. */
const APPEAR = { opacity: 0 };
const RISE_MS = 320;
const PANEL_MS = durationScale.panel;
const COUNT_MS = 520;
/** A small line inside a column: it has the rest of the second for itself. */
const SPARK_MS = 520;
const TIP_MS = 300;
/** Nothing moves any more after this, however late its turn comes. */
const LIMIT_MS = 980;
/** What a column waits for being at the bottom of the cell and not at the top. */
const LINE_BELOW_MS = 90;
/** With reduced motion, only a short fade. */
const FADE_MS = 120;
/** The wait of the first cells of the page; from the fourth on, that of the fourth. */
const CELL_DELAYS = [0, 35, 70, 100] as const;
/**
 * The turns of a list share this time: a long one does not take longer, and in a short one it is
 * seen that they go one after the other.
 */
const ROWS_MS: Readonly<Record<EntranceKind, number>> = { open: 320, data: 180 };
const LONGEST_ROW_STEP: Readonly<Record<EntranceKind, number>> = { open: 45, data: 24 };
/** From this row on, all of them arrive together. */
const LAST_ROW_STEP = 20;
/** Beyond this one, a row is simply there: nobody sees it arrive. */
const MAX_ROWS = 60;
/** How much of a cell, or of the screen if the cell is taller, has to be in view to start. */
const IN_VIEW = 0.15;
/** The bottom of the screen does not count: on a phone the menu covers it. */
const EDGE = 0.1;

/** Whether enough of a box is seen. `whole`: all of it is on screen, even if only at the edge. */
export function inView(
  box: { readonly top: number; readonly bottom: number },
  screen: number,
  whole: boolean,
): boolean {
  const height = box.bottom - box.top;
  const visible = Math.min(box.bottom, screen * (1 - EDGE)) - Math.max(box.top, 0);
  return whole || (visible > 0 && visible >= Math.min(height, screen) * IN_VIEW);
}

/** What part of the time has passed when the line reaches `place` (0 to 1 of the width). */
export function arrival(place: number): number {
  const s = 1 - Math.cbrt(1 - Math.min(Math.max(place, 0), 1));
  return 3 * (1 - s) ** 2 * s * 0.23 + 3 * (1 - s) * s * s * 0.32 + s ** 3;
}

/** What a row waits, in a list of `rows`. */
export function rowDelay(at: number, rows: number, kind: EntranceKind): number {
  const steps = Math.min(Math.max(rows - 1, 1), LAST_ROW_STEP);
  return Math.min(at, LAST_ROW_STEP) * Math.min(ROWS_MS[kind] / steps, LONGEST_ROW_STEP[kind]);
}

/** The wait of a movement that ends in time. */
export const inTime = (delay: number, duration: number): number =>
  Math.max(0, Math.min(delay, LIMIT_MS - duration));

/** What a figure says when it has gone through a part (0 to 1) of its way. */
export type CountUp = (share: number) => string;

/**
 * The way of a value up to itself, written as the value is. `undefined` if there is nothing to
 * count. At the end it writes the value as it arrived: a number would lose digits from the
 * sixteenth on.
 */
export function countUp(value: unknown, write: (value: unknown) => string): CountUp | undefined {
  const number = toNumber(value);
  if (number === null || number === 0) return undefined;
  const decimals = Math.min(20, /\.(\d+)$/.exec(String(value))?.[1]?.length ?? 0);
  const unit = 10 ** decimals;
  return (share) => write(share >= 1 ? value : Math.round(number * share * unit) / unit);
}

/** What is written around the digits: the sign, the currency and the unit. */
const around = (text: string) => text.replace(/[\p{Nd}\p{Zs}.,'’٫٬]/gu, "");

/**
 * The same way without the stretch where the unit or the sign is another: a figure that ends in
 * millions does not go through thousands, which would read as another figure. `said` is what is
 * shown of it, if it is not everything.
 */
export function countSteps(count: CountUp, said: CountUp = count): CountUp {
  const end = around(count(1));
  let from = 0;
  while (from < 1 && around(count(from)) !== end) from = Math.min(1, from + 0.02);
  return (share) => said(from + (1 - from) * share);
}

/** Every how much of a cell it is looked at again whether it is seen. */
const STEPS = Array.from({ length: 21 }, (_, step) => step / 20);

const counts = new WeakMap<Element, CountUp>();

/** The `ref` of an element marked as `figure`: how it writes its way, and what is shown of that. */
export const counting = (count: CountUp, said: CountUp) => (element: Element | null) => {
  if (element) counts.set(element, countSteps(count, said));
};

/** The entrance of a cell, for whoever draws on their own: a chart. */
export interface Entrance {
  /**
   * Calls when the cell is seen, or right away if it already was, with how long a line takes to be
   * drawn. With reduced motion there is no wait. It returns how to stop waiting.
   */
  whenSeen(draw: (duration: number) => void): () => void;
}

/** `null` outside a cell of the viewer: what is drawn there does not wait for anything. */
export const EntranceContext = createContext<Entrance | null>(null);

export interface EntranceControl extends Entrance {
  /**
   * The content of the cell is already in the page and has not been painted yet. It returns how to
   * leave everything as if it had never moved.
   */
  begin(cell: HTMLElement, kind: EntranceKind, onSeen: () => void): () => void;
}

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The marks of this cell, without those of the cells it carries inside. */
const marked = (cell: Element, what: string) =>
  [...cell.querySelectorAll<HTMLElement>(`[data-enter="${what}"]`)].filter(
    (one) => one.closest("[data-mx-cell]") === (cell.matches("[data-mx-cell]") ? cell : null),
  );

export function createEntrance(): EntranceControl {
  let seen = false;
  let duration = DRAW.open;
  const waiting = new Set<(duration: number) => void>();

  return {
    whenSeen(draw) {
      if (seen) {
        draw(duration);
        return () => undefined;
      }
      waiting.add(draw);
      return () => waiting.delete(draw);
    },
    begin(cell, kind, onSeen) {
      seen = false;
      duration = DRAW[kind];
      const still = reduced();
      const { animations, figures } = still ? fade(cell, kind) : prepareCell(cell, kind);
      let settle: () => void = () => undefined;
      const start = () => {
        if (seen) return;
        seen = true;
        observer?.disconnect();
        for (const one of animations) one.play();
        settle = play(figures);
        const drawing = [...waiting];
        waiting.clear();
        for (const draw of drawing) draw(duration);
        onSeen();
      };
      // On paper there is no moment to arrive: everything goes in its place.
      const print = () => {
        start();
        settle();
        for (const one of animations) one.finish();
      };
      const observer =
        still || typeof IntersectionObserver === "undefined"
          ? null
          : new IntersectionObserver(
              (entries) => {
                const seenNow = entries.some(
                  ({ isIntersecting, intersectionRatio, boundingClientRect }) =>
                    isIntersecting &&
                    inView(boundingClientRect, window.innerHeight, intersectionRatio >= 0.99),
                );
                if (seenNow) start();
              },
              { threshold: STEPS },
            );
      if (observer) observer.observe(cell);
      else start();
      window.addEventListener("beforeprint", print);
      return () => {
        observer?.disconnect();
        window.removeEventListener("beforeprint", print);
        settle();
        for (const one of animations) one.cancel();
      };
    },
  };
}

/** The figures go up, each in its turn. It returns how to leave them with their value. */
function play(figures: readonly Counted[]): () => void {
  let frame = 0;
  const from = performance.now();
  const step = (now: number) => {
    let going = false;
    for (const { element, count, delay } of figures) {
      const part = Math.min(1, Math.max(0, now - from - delay) / COUNT_MS);
      if (part === 1) delete element.dataset.counting;
      else {
        going = true;
        element.dataset.counting = count(1 - (1 - part) ** 3);
      }
    }
    if (going) frame = requestAnimationFrame(step);
  };
  if (figures.length > 0) step(from);
  return () => {
    cancelAnimationFrame(frame);
    for (const { element } of figures) delete element.dataset.counting;
  };
}

/**
 * The marked pieces of a screen that has just opened arrive, already in the page and still
 * unpainted: its panels and, inside them, the rest of the marks. What is in a cell of the viewer
 * goes on its own, with its data. `isNew` says which panels were not in the screen before: what
 * stays from one tab to another does not arrive again. Whoever only sees less motion gets a short fade. It returns how
 * to leave everything in its place.
 */
export function enterScreen(screen: HTMLElement, isNew: (panel: Element) => boolean): () => void {
  const onScreen = (one: Element) => {
    const { top, height } = one.getBoundingClientRect();
    return height > 0 && top < window.innerHeight;
  };
  const panels = [...screen.querySelectorAll<HTMLElement>('[data-enter="panel"]')].filter(
    (one) => !one.parentElement?.closest('[data-enter="panel"]') && isNew(one) && onScreen(one),
  );
  const still = reduced();
  const turns = new Map<Element, number>();
  const animations = panels.map((one, at) => {
    if (still) return held(one, [{ opacity: 0, offset: 0 }], FADE_MS, 0);
    const delay = CELL_DELAYS[Math.min(at, CELL_DELAYS.length - 1)] ?? 0;
    turns.set(one, delay);
    return held(one, [{ ...RISE, offset: 0 }], PANEL_MS, delay);
  });
  const inside = still ? [] : panels.map((one) => prepare(one, "open", turns.get(one) ?? 0, turns));
  animations.push(...inside.flatMap((one) => one.animations));
  for (const one of animations) one.play();
  const settle = play(inside.flatMap((one) => one.figures));
  return () => {
    settle();
    for (const one of animations) one.finish();
  };
}

/** A figure in two lines does not count: what is drawn over it goes in one, beyond its place. */
function inOneLine(element: Element): boolean {
  const line = Number.parseFloat(getComputedStyle(element).lineHeight);
  return !(element.getBoundingClientRect().height > line * 1.5);
}

interface Counted {
  readonly element: HTMLElement;
  readonly count: CountUp;
  readonly delay: number;
}
interface Prepared {
  readonly animations: readonly Animation[];
  readonly figures: readonly Counted[];
}

/** The content of the cell without its title, which was there before the data. */
const contentOf = (cell: Element) =>
  [...cell.children].filter((one): one is HTMLElement => one.tagName !== "H2");

function fade(cell: HTMLElement, kind: EntranceKind): Prepared {
  if (kind === "data") return { animations: [], figures: [] };
  return {
    animations: contentOf(cell).map((one) => held(one, [{ opacity: 0, offset: 0 }], FADE_MS, 0)),
    figures: [],
  };
}

/** An animation at its first frame, that waits to be started. It ends as the page is written. */
function held(
  element: Element,
  frames: Keyframe[],
  duration: number,
  delay: number,
  easing = ENTRANCE_EASING,
): Animation {
  const animation = element.animate(frames, {
    duration,
    delay: inTime(delay, duration),
    easing,
    fill: "backwards",
  });
  animation.pause();
  return animation;
}

function prepareCell(cell: HTMLElement, kind: EntranceKind): Prepared {
  const opening = kind === "open";
  const base = opening ? cellDelay(cell, cell.getBoundingClientRect()) : 0;
  const { animations, figures, whole } = prepare(cell, kind, base, new Map());
  // What has neither columns nor rows of its own arrives whole.
  const content = opening && whole ? contentOf(cell) : [];
  const rising = content.map((one) => held(one, [{ ...RISE, offset: 0 }], RISE_MS, base));
  return { animations: [...animations, ...rising], figures };
}

/**
 * Everything marked in a cell or a screen, held at its first frame. `turns` says when what is
 * already placed (a panel) arrives: what it carries inside goes with it. `whole`: nothing in it has
 * a turn of its own.
 */
function prepare(
  root: HTMLElement,
  kind: EntranceKind,
  base: number,
  turns: Map<Element, number>,
): Prepared & { readonly whole: boolean } {
  const opening = kind === "open";
  const animations: Animation[] = [];
  const turnOf = (element: Element): number => {
    for (let one = element.parentElement; one && one !== root; one = one.parentElement) {
      const turn = turns.get(one);
      if (turn !== undefined) return turn;
    }
    return base;
  };

  const columns = opening ? marked(root, "column") : [];
  for (const one of columns) {
    const box = root.getBoundingClientRect();
    const own = one.getBoundingClientRect();
    const said = one.dataset.enterAt;
    const across = said === undefined ? (own.left - box.left) / (box.width || 1) : Number(said);
    const down = said === undefined ? Math.max(0, own.top - box.top) / (box.height || 1) : 0;
    const delay = turnOf(one) + arrival(across) * DRAW.open + down * LINE_BELOW_MS;
    turns.set(one, delay);
    animations.push(held(one, [{ ...RISE, offset: 0 }], RISE_MS, delay));
  }

  const rows = marked(root, "row");
  const lists = new Map<Element | null, HTMLElement[]>();
  for (const one of rows) {
    const list = lists.get(one.parentElement);
    if (list) list.push(one);
    else lists.set(one.parentElement, [one]);
  }
  const beyond = new Set<Element>();
  for (const [, list] of lists) {
    const box = list[0] ? scrollBox(list[0], root) : null;
    const from = scrolls(box) ? APPEAR : RISE;
    list.forEach((one, at) => {
      if (at >= MAX_ROWS) {
        beyond.add(one);
        return;
      }
      const delay = turnOf(one) + rowDelay(at, list.length, kind);
      turns.set(one, delay);
      animations.push(held(one, [{ ...from, offset: 0 }], RISE_MS, delay));
    });
    // The last rows come from a bit further down: a box that does not scroll must not show a scroll
    // bar for that.
    if (!box || scrolls(box)) continue;
    const hidden = { overflowY: "hidden" };
    animations.push(held(box, [hidden, hidden], DRAW.open, 0));
  }

  const seenOnes = (what: string) =>
    marked(root, what).filter((one) => {
      const row = one.closest('[data-enter="row"]');
      return row === null || !beyond.has(row);
    });
  /** What goes inside something with a turn has less time left. */
  const drawing = (one: Element) =>
    turnOf(one) > base ? Math.min(SPARK_MS, DRAW[kind]) : DRAW[kind];
  for (const one of seenOnes("line")) {
    animations.push(
      held(
        one,
        // The point at its end sticks out of the box: the cut goes a bit further.
        [{ clipPath: "inset(-8px 100% -8px -8px)" }, { clipPath: "inset(-8px -8px -8px -8px)" }],
        drawing(one),
        turnOf(one),
      ),
    );
  }
  for (const one of seenOnes("tip")) {
    // As thick as it is drawn: its size is that of its stroke.
    const size = Number.parseFloat(getComputedStyle(one).strokeWidth) || 0;
    const frames = [
      { opacity: 0, strokeWidth: `${size * 0.55}px`, offset: 0 },
      { opacity: 1, strokeWidth: `${size * 1.5}px`, offset: 0.55 },
    ];
    const line = one.closest('[data-enter="line"]') ?? one;
    const delay = turnOf(line) + arrival(0.98) * drawing(line);
    animations.push(held(one, frames, TIP_MS, delay, BOUNCE_EASING));
  }
  for (const one of seenOnes("bar")) {
    animations.push(held(one, [{ transform: "scaleX(0)", offset: 0 }], drawing(one), turnOf(one)));
  }

  const figures = (opening ? marked(root, "figure") : []).flatMap((element): Counted[] => {
    const count = counts.get(element);
    return count && inOneLine(element)
      ? [{ element, count, delay: inTime(turnOf(element), COUNT_MS) }]
      : [];
  });
  return { animations, figures, whole: columns.length === 0 && rows.length === 0 };
}

/** The first cells of the page wait for each other; one that is reached by scrolling, no one. */
function cellDelay(cell: HTMLElement, box: DOMRect): number {
  if (box.top >= window.innerHeight) return 0;
  const all = [...document.querySelectorAll('[data-mx-cell]:not([data-mx-frame="bare"])')];
  return CELL_DELAYS[Math.min(all.indexOf(cell), CELL_DELAYS.length - 1)] ?? 0;
}

/** The box of the cell where a row can scroll, if there is one. */
function scrollBox(row: Element, cell: Element): HTMLElement | null {
  for (let box = row.parentElement; box && box !== cell; box = box.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return box;
  }
  return null;
}

const scrolls = (box: HTMLElement | null | undefined) =>
  !!box && box.scrollHeight > box.clientHeight;
