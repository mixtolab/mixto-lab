/**
 * Moving and resizing a widget on the drawn page (ADR 0352). The grid stays tidy by itself: what
 * the widget lands on goes below it, and what rested on it comes up.
 */
import { PAGE_GRID_COLUMNS, type PageBreakpoint } from "@mixto/core";
import { isBox } from "./insert-widget";
import type { DocumentObject } from "./model";

/** In cells of the grid. */
export type Arrangement =
  | { readonly kind: "move"; readonly dx: number; readonly dy: number }
  | { readonly kind: "resize"; readonly dw: number; readonly dh: number };

interface Box {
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
  // One step goes past the next widget, however far it is.
  if (asked.dy < 0) {
    const above = others.filter((o) => across(o, moved) && o.y < box.y);
    if (above.length > 0) y = Math.min(y, Math.max(...above.map((o) => o.y + o.h)) - 1);
  }
  if (asked.dy > 0) {
    const below = others.filter((o) => across(o, moved) && o.y >= box.y + box.h);
    if (below.length > 0) y = Math.max(y, Math.min(...below.map((o) => o.y)) - box.h + 1);
  }
  return { ...box, x, y: Math.max(y, 0) };
}

type Least = { readonly w: number; readonly h: number };

/**
 * The boxes of one grid with one of them moved or resized; `null` if nothing changes or it does not
 * fit. Widgets that already shared a box are never seen together (their conditions exclude each
 * other), so they still may.
 */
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

  const order = boxes
    .map((_, i) => i)
    .filter((i) => i !== at)
    .sort((a, b) => byPlace(boxes[a] as Box, boxes[b] as Box));
  const later = (b: Box) =>
    asked.kind === "resize"
      ? b.y >= own.y
      : goal.y > own.y
        ? b.y >= goal.y + goal.h
        : b.y + b.h > goal.y;
  const found = order.findIndex((i) => later(boxes[i] as Box));
  order.splice(found === -1 ? order.length : found, 0, at);

  const placed = new Map<number, Box>();
  for (const i of order) {
    const before = boxes[i] as Box;
    const box = i === at ? { ...goal } : { ...before };
    // How far it was from what it rested on: that space stays.
    let support = 0;
    let kept = 0;
    let floor = 0;
    // What it rested on went somewhere else: it comes up, without the space there was between.
    let left = false;
    for (const [j, other] of boxes.entries()) {
      if (j === i || crosses(before, other)) continue;
      const rests = across(before, other) && other.y + other.h <= before.y;
      if (rests) support = Math.max(support, other.y + other.h);
      const now = placed.get(j);
      if (now === undefined) {
        left ||= rests && j === at;
        continue;
      }
      if (rests) kept = Math.max(kept, now.y + now.h);
      if (across(box, now)) floor = Math.max(floor, now.y + now.h);
    }
    const gap = left ? 0 : before.y - support;
    // The widget being moved rests on whatever it lands on.
    box.y = i === at && asked.kind === "move" ? floor : Math.max(floor, kept + gap);
    if (box.y > LAST_ROW) return null;
    placed.set(i, box);
  }
  const result = boxes.map((_, i) => placed.get(i) as Box);
  const same = result.every((box, i) => {
    const old = boxes[i] as Box;
    return box.x === old.x && box.y === old.y && box.w === old.w && box.h === old.h;
  });
  return same ? null : result;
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
