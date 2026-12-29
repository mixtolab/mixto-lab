/**
 * How the content of a cell arrives (ADR 0302): what each piece is, and when its turn comes. A
 * piece only says what it is with `data-enter`; every time, distance and curve is here.
 *
 * - `figure`: counts up to its value without moving what is beside it.
 * - `column`: what has a place across the cell; it arrives when the uncovering line passes by.
 * - `line`: a drawing that is uncovered from left to right.
 * - `bar`: grows from the left.
 * - `row`: one line of a list, one after the other.
 *
 * It is done with the browser's own animations, never with a `style` attribute (the content policy
 * blocks it, ADR 0058): on finishing, nothing is left on the element. The final value is in the page
 * from the start; the count is drawn over it.
 */
import { createContext } from "react";
import { toNumber } from "./numbers";

/** The cell opens, or it was already open and only its data changed. */
export type EntranceKind = "open" | "data";

/** Brakes on arriving. The chart layer uses the same one for its lines. */
export const ENTRANCE_EASING = "cubic-bezier(0.23,1,0.32,1)";

/** How long the uncovering of a line lasts, in milliseconds. */
const DRAW: Readonly<Record<EntranceKind, number>> = { open: 800, data: 600 };
const RISE = { opacity: 0, transform: "translateY(8px)" };
/** Of the rows that scroll: they are placed by their height, so none is ever out of its place. */
const APPEAR = { opacity: 0 };
const RISE_MS = 320;
const COUNT_MS = 520;
/** What a column waits for being at the bottom of the cell and not at the top. */
const LINE_BELOW_MS = 90;
/** With reduced motion, only a short fade. */
const FADE_MS = 120;
/** The wait of the first cells of the page; from the fourth on, that of the fourth. */
const CELL_DELAYS = [0, 35, 70, 100] as const;
const ROW_STEP: Readonly<Record<EntranceKind, number>> = { open: 16, data: 9 };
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

export const rowDelay = (at: number, kind: EntranceKind): number =>
  Math.min(at, LAST_ROW_STEP) * ROW_STEP[kind];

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
    (one) => one.closest("[data-mx-cell]") === cell,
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
      const { animations, figures } = still ? fade(cell, kind) : prepare(cell, kind);
      let frame = 0;
      const settle = () => {
        cancelAnimationFrame(frame);
        for (const { element } of figures) delete element.dataset.counting;
      };
      const start = () => {
        if (seen) return;
        seen = true;
        observer?.disconnect();
        for (const one of animations) one.play();
        if (figures.length > 0) {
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
          step(from);
        }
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
function held(element: Element, frames: Keyframe[], duration: number, delay: number): Animation {
  const animation = element.animate(frames, {
    duration,
    delay,
    easing: ENTRANCE_EASING,
    fill: "backwards",
  });
  animation.pause();
  return animation;
}

function prepare(cell: HTMLElement, kind: EntranceKind): Prepared {
  const opening = kind === "open";
  const box = cell.getBoundingClientRect();
  const animations: Animation[] = [];
  const base = opening ? cellDelay(cell, box) : 0;
  /** When what is inside a column or a row arrives: with it. */
  const turns = new Map<Element, number>();
  const turnOf = (element: Element): number => {
    const carrier = element.parentElement?.closest('[data-enter="column"],[data-enter="row"]');
    return (carrier && turns.get(carrier)) ?? base;
  };

  const columns = opening ? marked(cell, "column") : [];
  for (const one of columns) {
    const own = one.getBoundingClientRect();
    const across = (own.left - box.left) / (box.width || 1);
    const down = Math.max(0, own.top - box.top) / (box.height || 1);
    const delay = base + arrival(across) * DRAW.open + down * LINE_BELOW_MS;
    turns.set(one, delay);
    animations.push(held(one, [{ ...RISE, offset: 0 }], RISE_MS, delay));
  }

  const rows = marked(cell, "row");
  const places = new Map<Element | null, number>();
  const boxes = new Map<Element | null, HTMLElement | null>();
  const beyond = new Set<Element>();
  for (const one of rows) {
    const at = places.get(one.parentElement) ?? 0;
    places.set(one.parentElement, at + 1);
    if (at === 0) boxes.set(one.parentElement, scrollBox(one, cell));
    if (at >= MAX_ROWS) {
      beyond.add(one);
      continue;
    }
    const delay = base + rowDelay(at, kind);
    turns.set(one, delay);
    const from = scrolls(boxes.get(one.parentElement)) ? APPEAR : RISE;
    animations.push(held(one, [{ ...from, offset: 0 }], RISE_MS, delay));
  }
  for (const list of boxes.values()) {
    // The last rows come from a bit further down: a box that does not scroll must not show a scroll
    // bar for that.
    if (!list || scrolls(list)) continue;
    const hidden = { overflowY: "hidden" };
    animations.push(held(list, [hidden, hidden], DRAW.open, 0));
  }

  // What has neither columns nor rows of its own arrives whole.
  if (opening && columns.length === 0 && rows.length === 0) {
    for (const one of contentOf(cell)) {
      animations.push(held(one, [{ ...RISE, offset: 0 }], RISE_MS, base));
    }
  }

  const seenOnes = (what: string) =>
    marked(cell, what).filter((one) => {
      const row = one.closest('[data-enter="row"]');
      return row === null || !beyond.has(row);
    });
  for (const one of seenOnes("line")) {
    animations.push(
      held(
        one,
        // The point at its end sticks out of the box: the cut goes a bit further.
        [{ clipPath: "inset(-8px 100% -8px -8px)" }, { clipPath: "inset(-8px -8px -8px -8px)" }],
        DRAW[kind],
        turnOf(one),
      ),
    );
  }
  for (const one of seenOnes("bar")) {
    animations.push(held(one, [{ transform: "scaleX(0)", offset: 0 }], DRAW[kind], turnOf(one)));
  }

  const figures = (opening ? marked(cell, "figure") : []).flatMap((element): Counted[] => {
    const count = counts.get(element);
    return count ? [{ element, count, delay: turnOf(element) }] : [];
  });
  return { animations, figures };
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
