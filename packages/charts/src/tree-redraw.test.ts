/**
 * A tree keeps its nodes by name from one drawing to the next. Drawn again with other data, it has
 * to look as if drawn for the first time: no crash, and no edge left over or missing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openChart } from "./chart";
import type { ChartOption, DrawMotion } from "./option";
import { SVG_SURFACE, svgOf } from "./testing/draw";
import { firstDrawing, piecesOf, SETTINGS } from "./testing/pieces";

interface Node {
  name: string;
  value: number;
  children?: Node[];
}
const node = (name: string, ...children: Node[]): Node => ({
  name,
  value: 1,
  ...(children.length > 0 ? { children } : {}),
});

const start = node("total", node("north", node("coast")), node("south"));
const CASES: ReadonlyArray<readonly [string, Node | null, Node | null]> = [
  ["a parent is renamed", start, node("total", node("east", node("coast")), node("south"))],
  ["the root is renamed", start, node("all", node("north", node("coast")), node("south"))],
  ["a leaf is renamed", start, node("total", node("north", node("hill")), node("south"))],
  ["a leaf goes", node("total", node("north"), node("south")), node("total", node("north"))],
  ["an only child goes", start, node("total", node("north"), node("south"))],
  [
    "a subtree goes",
    node("total", node("north", node("coast", node("port"))), node("south")),
    node("total", node("south")),
  ],
  ["parent and child swap", node("a", node("b")), node("b", node("a"))],
  ["a child becomes the root", node("a", node("b")), node("b")],
  ["the one node is renamed", node("a"), node("b")],
  ["the data goes", start, null],
  ["the data arrives", null, start],
];

const treeOf = (root: Node | null, edgeShape: string): ChartOption => ({
  series: [{ type: "tree", edgeShape, data: root ? [root] : [] }],
});

const PACE: DrawMotion = { duration: 100, easing: "linear" };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Runs the animation to its end. */
function settle(chart: ReturnType<typeof openChart>["chart"]): void {
  const clock = chart.getZr().animation as unknown as { update(): void };
  for (let frame = 0; frame < 40; frame += 1) {
    vi.advanceTimersByTime(100);
    clock.update();
  }
}

describe.each(["curve", "polyline"])("a tree with %s edges drawn again", (edgeShape) => {
  describe.each([
    ["without motion", false],
    ["with motion", PACE],
  ] as const)("%s", (_, motion) => {
    it.each(CASES)("looks like a first drawing when %s", (_case, from, to) => {
      const settings = { ...SETTINGS, motion, option: treeOf(from, edgeShape) };
      const { chart, handle } = openChart(null, settings, SVG_SURFACE);
      settle(chart);
      handle.setOption(treeOf(to, edgeShape));
      settle(chart);
      const redrawn = piecesOf(svgOf(chart));
      chart.dispose();
      expect(redrawn).toEqual(firstDrawing(treeOf(to, edgeShape)));
    });
  });
});
