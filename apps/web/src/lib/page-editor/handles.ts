/**
 * What the handles of a widget ask for (ADR 0352): one cell with each arrow, and with the pointer
 * as many as it went over. While it is dragged the cell follows the pointer, and the page is only
 * written on letting go, so that a drag is undone at once.
 */
import { PAGE_GRID_COLUMNS } from "@mixto/core";
import { GRID_GAP_STEPS, GRID_ROW_STEPS } from "@/lib/viewer/grid-css";
import type { Arrangement } from "./arrange";

type Kind = Arrangement["kind"];

const arrangement = (kind: Kind, x: number, y: number): Arrangement =>
  kind === "move" ? { kind, dx: x, dy: y } : { kind, dw: x, dh: y };

const ARROWS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export function keyed(kind: Kind, key: string): Arrangement | null {
  const step = ARROWS[key];
  return step === undefined ? null : arrangement(kind, ...step);
}

/** How many cells a distance in pixels is, in a grid of that width and gap. */
export function cellsOver(
  kind: Kind,
  distance: { readonly x: number; readonly y: number },
  grid: { readonly width: number; readonly gap: number },
): Arrangement | null {
  const column = (grid.width + grid.gap) / PAGE_GRID_COLUMNS;
  // The gap and the rows come from the same spacing unit of the theme (`grid-css.ts`).
  const row = (grid.gap / GRID_GAP_STEPS) * GRID_ROW_STEPS + grid.gap;
  if (!(column > 0 && row > 0)) return null;
  const x = Math.round(distance.x / column);
  const y = Math.round(distance.y / row);
  return x === 0 && y === 0 ? null : arrangement(kind, x, y);
}

export function dragged(
  kind: Kind,
  {
    event,
    handle,
    cell,
    grid,
  }: { event: PointerEvent; handle: HTMLElement; cell: HTMLElement; grid: HTMLElement },
  done: (asked: Arrangement) => void,
): void {
  const from = { x: event.clientX, y: event.clientY };
  const size = { width: cell.offsetWidth, height: cell.offsetHeight };
  const listening = new AbortController();
  handle.setPointerCapture(event.pointerId);
  const distance = (at: PointerEvent) => ({ x: at.clientX - from.x, y: at.clientY - from.y });
  // Written through the style object: the content policy blocks the `style` attribute (ADR 0058).
  const follow = (at: PointerEvent) => {
    const { x, y } = distance(at);
    if (kind === "move") cell.style.transform = `translate(${x}px, ${y}px)`;
    else {
      cell.style.width = `${Math.max(size.width + x, 0)}px`;
      cell.style.height = `${Math.max(size.height + y, 0)}px`;
    }
    cell.style.opacity = "0.8";
  };
  const release = () => {
    listening.abort();
    for (const property of ["transform", "width", "height", "opacity"]) {
      cell.style.removeProperty(property);
    }
  };
  const options = { signal: listening.signal };
  handle.addEventListener("pointermove", follow, options);
  handle.addEventListener(
    "pointerup",
    (at) => {
      release();
      const gap = Number.parseFloat(getComputedStyle(grid).columnGap) || 0;
      const asked = cellsOver(kind, distance(at), { width: grid.clientWidth, gap });
      if (asked !== null) done(asked);
    },
    options,
  );
  handle.addEventListener("pointercancel", release, options);
  // Escape lets go without changing anything, and does not close the settings.
  window.addEventListener(
    "keydown",
    (pressed) => {
      if (pressed.key !== "Escape") return;
      pressed.preventDefault();
      pressed.stopPropagation();
      release();
    },
    { ...options, capture: true },
  );
}
