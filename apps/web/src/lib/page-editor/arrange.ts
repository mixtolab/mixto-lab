/**
 * How the widgets of a grid stay together when one of them is moved, resized or taken out (ADR 0352
 * and 0453). There is one rule for all of it: what rested on it comes up, the space somebody left stays,
 * and what rests on something else does not move.
 */
import { PAGE_GRID_COLUMNS, type PageBreakpoint } from "@mixto/core";
import { isBox } from "./insert-widget";
import type { DocumentObject } from "./model";

/** In cells of the grid. */
export type Arrangement =
  | { readonly kind: "move"; readonly dx: number; readonly dy: number }
  | { readonly kind: "resize"; readonly dw: number; readonly dh: number };

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The largest a document admits. */
const LAST_ROW = 999;
const TALLEST = 100;

type Dict = Record<string, unknown>;
const record = (value: unknown): Dict =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Dict) : {};

const clamp = (value: number, from: number, to: number) => Math.max(from, Math.min(value, to));
const across = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w;
const crosses = (a: Box, b: Box) => across(a, b) && a.y < b.y + b.h && b.y < a.y + a.h;
const byPlace = (a: Box, b: Box) => a.y - b.y || a.x - b.x;
const bottom = (box: Box) => box.y + box.h;
/** Whether the first one is above the second, over some of its columns. */
const above = (a: Box, b: Box) => across(a, b) && bottom(a) <= b.y;
const inOrder = (boxes: readonly Box[]) =>
  boxes.map((_, i) => i).sort((a, b) => byPlace(boxes[a] as Box, boxes[b] as Box));

/**
 * The space somebody left over a box. One that starts on the same line as another with no space was
 * put there by that line: it has none of its own.
 */
function spaceOver(boxes: readonly Box[], own: Box): number {
  const spaces = boxes
    .filter((box) => box.y === own.y)
    .map((box) => box.y - Math.max(0, ...boxes.filter((one) => above(one, box)).map(bottom)));
  return Math.min(...spaces);
}

/**
 * The boxes of one grid once some of them are somewhere else or measure something else (`goals`; with
 * `null`, it is no longer there), each one placed after those of `order` before it. `lands` is the one that
 * was moved: it rests on whatever it lands on, but not higher than `from`. `null` if it does not fit.
 *
 * Widgets that already shared a box are never seen together (their conditions exclude each other), so they
 * still may.
 */
function settle(
  boxes: readonly Box[],
  goals: ReadonlyMap<number, Box | null>,
  order: readonly number[] = inOrder(boxes),
  lands: { readonly at: number; readonly from: number } | null = null,
): readonly (Box | null)[] | null {
  const placed = new Map<number, Box>();
  for (const i of order) {
    const before = boxes[i] as Box;
    const goal = goals.get(i);
    if (goal === null) continue;
    const box = { ...(goal ?? before) };
    // How far it was from what it rested on, and where that is now.
    let support = 0;
    let kept = 0;
    let floor = 0;
    // What it rested on and is not over it any more: it left, went past it or to one side.
    let gone: Box | null = null;
    for (const [j, other] of boxes.entries()) {
      if (j === i || crosses(before, other)) continue;
      const now = placed.get(j);
      if (now !== undefined && across(box, now)) floor = Math.max(floor, bottom(now));
      if (!above(other, before)) continue;
      if (goals.has(j) && (now === undefined || !across(before, now))) {
        if (gone === null || bottom(other) > bottom(gone)) gone = other;
        continue;
      }
      support = Math.max(support, bottom(other));
      if (now !== undefined) kept = Math.max(kept, bottom(now));
    }
    let space = before.y - support;
    if (gone !== null && bottom(gone) > support) {
      // It takes the place of the one that went. The space there was over that one or over this one
      // stays: it is what sets two groups apart. At the top there is no group, and what now holds it may
      // have been beside the one that went.
      const over = spaceOver(boxes, gone);
      space =
        support === 0
          ? over
          : Math.max(Math.min(over, Math.max(0, gone.y - support)), spaceOver(boxes, before));
    }
    box.y = Math.max(floor, i === lands?.at ? lands.from : kept + space);
    if (box.y > LAST_ROW) return null;
    placed.set(i, box);
  }
  return boxes.map((_, i) => placed.get(i) ?? null);
}

/** Where the widget is asked to go, within the grid. */
function target(box: Box, others: readonly Box[], asked: Arrangement, least: Least): Box {
  if (asked.kind === "resize") {
    // What is already smaller or larger than the limits is not forced into them by the other side.
    const w = clamp(box.w + asked.dw, Math.min(least.w, box.w), PAGE_GRID_COLUMNS - box.x);
    const h = clamp(box.h + asked.dh, Math.min(least.h, box.h), Math.max(TALLEST, box.h));
    return { ...box, w, h };
  }
  const x = clamp(box.x + asked.dx, 0, PAGE_GRID_COLUMNS - box.w);
  let y = clamp(box.y + asked.dy, 0, LAST_ROW);
  const moved = { ...box, x };
  // One step down goes past the next widget, however far it is: on the way there is nothing to rest on.
  if (asked.dy > 0) {
    const below = others.filter((o) => across(o, moved) && o.y >= bottom(box));
    if (below.length > 0) y = Math.max(y, Math.min(...below.map((o) => o.y)) - box.h + 1);
  }
  return { ...box, x, y };
}

/**
 * From which row the widget that is moved may rest on what is over it. Up, it closes the space it has over
 * it before it goes past another (ADR 0454); and going past one that somebody set apart, it takes its place
 * with that space. To one side, it stays on its row if what is over it there ends where it did.
 */
function landing(boxes: readonly Box[], own: Box, goal: Box): number {
  const others = boxes.filter((box) => box !== own);
  if (goal.y === own.y) {
    const over = (box: Box) => Math.max(0, ...others.filter((one) => above(one, box)).map(bottom));
    return over(goal) === over(own) ? own.y : 0;
  }
  if (goal.y > own.y) return 0;
  const [first] = others
    .filter((one) => across(one, goal) && one.y < own.y && bottom(one) > goal.y)
    .sort(byPlace);
  return first !== undefined && goal.y >= first.y && spaceOver(boxes, first) > 0 ? first.y : 0;
}

type Least = { readonly w: number; readonly h: number };

/** The boxes of one grid with one of them moved or resized; `null` if nothing changes or it does not fit. */
export function arrangeBoxes(
  boxes: readonly Box[],
  at: number,
  asked: Arrangement,
  least: Least,
): Box[] | null {
  const own = boxes[at];
  if (own === undefined) return null;
  const others = boxes.filter((_, i) => i !== at);
  const goal = target(own, others, asked, least);
  if (goal.x === own.x && goal.y === own.y && goal.w === own.w && goal.h === own.h) return null;

  // Only what is over some of its columns goes after it, with what rests on that: one at its side says
  // nothing, and a low one beside a tall one that it goes past stays where it is.
  const goesAfter = (b: Box) =>
    asked.kind === "resize"
      ? b.y >= own.y
      : goal.y > own.y
        ? b.y >= bottom(goal)
        : across(b, goal) && bottom(b) > goal.y;
  const before: number[] = [];
  const after: number[] = [];
  for (const i of inOrder(boxes)) {
    if (i === at) continue;
    const box = boxes[i] as Box;
    const later = goesAfter(box) || after.some((j) => above(boxes[j] as Box, box));
    (later ? after : before).push(i);
  }

  const lands = asked.kind === "move" ? { at, from: landing(boxes, own, goal) } : null;
  const settled = settle(boxes, new Map([[at, goal]]), [...before, at, ...after], lands);
  if (settled === null) return null;
  const result = settled.map((box, i) => box ?? (boxes[i] as Box));
  const same = result.every((box, i) => {
    const old = boxes[i] as Box;
    return box.x === old.x && box.y === old.y && box.w === old.w && box.h === old.h;
  });
  return same ? null : result;
}

export const SCREENS = ["phone", "tablet", "desktop"] as const;
export type Screen = (typeof SCREENS)[number];

/**
 * The document once the widget `id` leaves its grid or measures something else there, on every screen.
 * `goal` says with what box each one that changes stays, and `null` that the widget goes: its own box is
 * left as it was, for whoever takes it out or puts it somewhere else.
 */
export function rearranged(
  document: DocumentObject,
  id: string,
  goal: (own: Box, beside: readonly Box[], screen: Screen) => ReadonlyMap<Box, Box> | null,
): DocumentObject {
  const widgets = (Array.isArray(document.widgets) ? (document.widgets as unknown[]) : []).map(
    record,
  );
  const chosen = widgets.find((widget) => widget.id === id);
  if (chosen === undefined) return document;
  const place = placeOf(chosen);
  const layouts = new Map<Dict, Dict>();
  for (const screen of SCREENS) {
    const beside = widgets.filter(
      (widget) => placeOf(widget) === place && isBox(record(widget.layout)[screen]),
    );
    const boxes = beside.map((widget) => record(widget.layout)[screen] as Box);
    const at = beside.indexOf(chosen);
    const own = boxes[at];
    if (own === undefined) continue;
    const asked = goal(own, boxes, screen);
    const goals =
      asked === null
        ? new Map([[at, null]])
        : new Map([...asked].map(([box, next]) => [boxes.indexOf(box), next]));
    for (const [i, box] of (settle(boxes, goals) ?? boxes).entries()) {
      const widget = beside[i] as Dict;
      if (box !== null) layouts.set(widget, { ...layouts.get(widget), [screen]: box });
    }
  }
  return {
    ...document,
    widgets: widgets.map((widget) => {
      const layout = layouts.get(widget);
      return layout === undefined
        ? widget
        : { ...widget, layout: { ...record(widget.layout), ...layout } };
    }),
  };
}

/** The place of a widget: the page, or an area of a container. */
const placeOf = (widget: unknown): string => {
  const parent = record(record(record(widget).layout).parent);
  return `${String(parent.widget ?? "")}\u0000${String(parent.area ?? "")}`;
};

/**
 * The document with that widget moved or resized on the screen being looked at, or `null` if
 * nothing changes. While the tablet layout of its grid is the same as the computer one, both follow.
 */
export function arrangeWidget(
  document: DocumentObject,
  id: string,
  breakpoint: PageBreakpoint,
  asked: Arrangement,
  least: Least,
): DocumentObject | null {
  const widgets = Array.isArray(document.widgets) ? (document.widgets as unknown[]) : [];
  const chosen = widgets.find((widget) => record(widget).id === id);
  if (chosen === undefined) return null;
  const place = placeOf(chosen);
  const beside = widgets.filter(
    (widget) =>
      placeOf(widget) === place && isBox(record(record(widget).layout)[breakpoint]) === true,
  );
  const boxAt = (widget: unknown, screen: PageBreakpoint) =>
    record(record(widget).layout)[screen] as Box;
  const arranged = arrangeBoxes(
    beside.map((widget) => boxAt(widget, breakpoint)),
    beside.indexOf(chosen),
    asked,
    least,
  );
  if (arranged === null) return null;
  const tabletFollows =
    breakpoint === "desktop" &&
    beside.every((widget) => {
      const [a, b] = [boxAt(widget, "tablet"), boxAt(widget, "desktop")];
      return isBox(a) && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
    });
  return {
    ...document,
    widgets: widgets.map((widget) => {
      const box = arranged[beside.indexOf(widget)];
      if (box === undefined) return widget;
      const layout = record(record(widget).layout);
      return {
        ...record(widget),
        layout: {
          ...layout,
          [breakpoint]: box,
          ...(tabletFollows ? { tablet: { ...box } } : {}),
        },
      };
    }),
  };
}
