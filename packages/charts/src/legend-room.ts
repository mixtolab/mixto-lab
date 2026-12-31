/**
 * The room the library legend takes in a chart without a grid of its own. The layer's grid reaches
 * one theme space unit from the canvas edge, and the library draws its legend without asking the
 * grid: it came out over the drawing (ADR 0194, «What remains»).
 *
 * The room is worked out again on every full update, also a resize, once the grid exists and before
 * it is laid out. The legend is not drawn yet, so it is measured here the way the library lays it
 * out: each item is its icon, a gap and its name, and the items wrap as words do.
 */

/** Of the box, what a legend can take from the drawing: the drawing always has some room. */
const ROOM_SHARE = 0.6;
/** What the library leaves between the icon of an item and its name (`LegendView`). */
const ICON_GAP = 5;

export type Side = "top" | "right" | "bottom" | "left";

interface Size {
  readonly width: number;
  readonly height: number;
}

interface Reader {
  get(path: string): unknown;
}

export interface LegendModel extends Reader {
  option: { plotGap?: unknown };
  getData(): readonly Reader[];
  getModel(path: "textStyle"): Reader & { getFont(): string };
}

export interface RoomModels {
  eachComponent(type: "legend", visit: (legend: LegendModel) => void): void;
  getComponent(type: "grid"): { option: Partial<Record<Side, unknown>> } | undefined;
}

export interface RoomBox {
  getWidth(): number;
  getHeight(): number;
}

/**
 * Says of each legend of an option without a grid how far the drawing stays from it, in pixels.
 * An option with a grid of its own already says where the drawing goes.
 */
export function askLegendRoom<T extends object>(option: T, gap: number): T {
  const { legend, grid } = option as Record<string, unknown>;
  if (legend === undefined || grid !== undefined) return option;
  const ask = (one: unknown) => ({ ...(one as object), plotGap: gap });
  return { ...option, legend: Array.isArray(legend) ? legend.map(ask) : ask(legend) };
}

/** A position of the library: pixels, or a share of the box. `NaN` for a word. */
function pixels(value: unknown, total: number): number {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return Number.NaN;
  return value.endsWith("%") ? (Number.parseFloat(value) / 100) * total : Number(value);
}

/**
 * The edge a legend sits against and how far from it. A lying legend goes at the top or at the
 * bottom; a standing one, at one side. One put in the middle is there on purpose.
 */
function edgeOf(legend: Reader, standing: boolean, box: Size): [Side, number] | null {
  const [near, far]: [Side, Side] = standing ? ["left", "right"] : ["top", "bottom"];
  const total = standing ? box.width : box.height;
  for (const side of [near, far]) {
    const value = legend.get(side);
    if (value === near) return [near, 0];
    if (value === far) return [far, 0];
    const offset = pixels(value, total);
    if (!Number.isNaN(offset)) return [side, offset];
  }
  return null;
}

/** How wide the items of a lying legend, or how tall those of a standing one, wrapped. */
function wrapped(
  items: readonly (Size | null)[],
  standing: boolean,
  most: number,
  gap: number,
): number {
  let along = 0;
  let before = 0;
  let thick = 0;
  for (const item of items) {
    const length = item ? (standing ? item.height : item.width) : 0;
    const across = item ? (standing ? item.width : item.height) : 0;
    // `null` is a line break the option wrote.
    if (item === null || (along > 0 && along + length > most)) {
      before += thick + gap;
      along = 0;
      thick = 0;
    }
    if (item) {
      along += length + gap;
      thick = Math.max(thick, across);
    }
  }
  return before + thick;
}

function itemsOf(
  legend: LegendModel,
  widthOf: (text: string, font: string) => number,
): (Size | null)[] {
  const icon = { width: Number(legend.get("itemWidth")), height: Number(legend.get("itemHeight")) };
  const style = legend.getModel("textStyle");
  const font = style.getFont();
  const line = Number(style.get("fontSize"));
  return legend.getData().map((item) => {
    const name = String(item.get("name"));
    if (name === "" || name === "\n") return null;
    const lines = name.split("\n");
    return {
      width: icon.width + ICON_GAP + Math.max(...lines.map((text) => widthOf(text, font))),
      height: Math.max(icon.height, lines.length * line),
    };
  });
}

export function keepLegendRoom(
  models: RoomModels,
  chart: RoomBox,
  widthOf: (text: string, font: string) => number,
): void {
  const grid = models.getComponent("grid");
  if (!grid) return;
  const box = { width: chart.getWidth(), height: chart.getHeight() };
  const room = new Map<Side, number>();
  models.eachComponent("legend", (legend) => {
    const gap = legend.option.plotGap;
    if (typeof gap !== "number" || legend.get("show") === false) return;
    const items = itemsOf(legend, widthOf);
    const standing = legend.get("orient") === "vertical";
    const edge = edgeOf(legend, standing, box);
    if (!edge || items.length === 0) return;
    const [side, offset] = edge;
    const padding = Number(legend.get("padding"));
    // A lying legend wraps at the width of the box; a standing one, at what is left of its height.
    const most = standing
      ? box.height - 2 * padding - (pixels(legend.get("bottom"), box.height) || 0)
      : box.width - 2 * padding;
    const thick = wrapped(items, standing, most, Number(legend.get("itemGap")));
    const taken = offset + thick + 2 * padding + gap;
    const limit = ROOM_SHARE * (standing ? box.width : box.height);
    room.set(side, Math.max(room.get(side) ?? 0, Math.min(taken, limit)));
  });
  for (const [side, taken] of room) grid.option[side] = taken;
}
