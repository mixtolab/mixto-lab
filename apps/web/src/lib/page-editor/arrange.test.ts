import { validatePage } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { type Arrangement, arrangeBoxes, arrangeWidget, type Box, rearranged } from "./arrange";
import type { DocumentObject } from "./model";

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
const least = { w: 2, h: 1 };
const move = (dx: number, dy: number): Arrangement => ({ kind: "move", dx, dy });
const resize = (dw: number, dh: number): Arrangement => ({ kind: "resize", dw, dh });
const arrange = (boxes: ReturnType<typeof box>[], at: number, asked: Arrangement) =>
  arrangeBoxes(boxes, at, asked, least);

describe("moving a widget", () => {
  const stacked = [box(0, 0, 12, 2), box(0, 2, 12, 4), box(0, 6, 12, 2)];
  const swapped = [box(0, 4, 12, 2), box(0, 0, 12, 4), box(0, 6, 12, 2)];

  it("goes past the one below with one step, whatever its height", () => {
    expect(arrange(stacked, 0, move(0, 1))).toEqual(swapped);
  });

  it("goes past the one above with one step", () => {
    expect(arrange(swapped, 0, move(0, -1))).toEqual(stacked);
  });

  it("down, reaches over a space left empty; up, closes it first (ADR 0454)", () => {
    const apart = [box(0, 0, 12, 2), box(0, 9, 12, 2)];
    expect(arrange(apart, 0, move(0, 1))).toEqual([box(0, 2, 12, 2), box(0, 0, 12, 2)]);
    const together = [box(0, 0, 12, 2), box(0, 2, 12, 2)];
    expect(arrange(apart, 1, move(0, -1))).toEqual(together);
    expect(arrange(together, 1, move(0, -1))).toEqual([box(0, 2, 12, 2), box(0, 0, 12, 2)]);
    // Dragged part of the way it closes it too, and dragged over the other it goes past it.
    expect(arrange(apart, 1, move(0, -4))).toEqual(together);
    expect(arrange(apart, 1, move(0, -8))).toEqual([box(0, 2, 12, 2), box(0, 0, 12, 2)]);
  });

  it("a page that came with a gap at the top closes with the arrows, in its order", () => {
    // A map with a gap over it, and a row of figures that was added under it.
    const added = [box(0, 4, 12, 6), box(0, 10, 12, 2)];
    const past = [box(0, 6, 12, 6), box(0, 4, 12, 2)];
    expect(arrange(added, 1, move(0, -1))).toEqual(past);
    // What rests on it goes with it: no gap is left between the two.
    expect(arrange(past, 1, move(0, -1))).toEqual([box(0, 2, 12, 6), box(0, 0, 12, 2)]);
    // The same gap between the two: the map goes up to the row, and not over it.
    expect(arrange([box(0, 4, 12, 6), box(0, 0, 12, 2)], 0, move(0, -1))).toEqual([
      box(0, 2, 12, 6),
      box(0, 0, 12, 2),
    ]);
  });

  it("one step goes past one, also beside one that is taller than both", () => {
    const boxes = [box(6, 6, 6, 3), box(0, 0, 6, 10), box(6, 0, 6, 3), box(6, 3, 6, 3)];
    expect(arrange(boxes, 0, move(0, -1))).toEqual([
      box(6, 3, 6, 3),
      box(0, 0, 6, 10),
      box(6, 0, 6, 3),
      box(6, 6, 6, 3),
    ]);
  });

  it("to one side it does not go up: the space over it is still there", () => {
    const boxes = [box(0, 5, 4, 2), box(0, 0, 12, 2)];
    expect(arrange(boxes, 0, move(1, 0))).toEqual([box(1, 5, 4, 2), box(0, 0, 12, 2)]);
  });

  it("pushes down what it lands on when it goes to the side", () => {
    const row = [box(0, 0, 6, 2), box(6, 0, 6, 2)];
    expect(arrange(row, 0, move(1, 0))).toEqual([box(1, 0, 6, 2), box(6, 2, 6, 2)]);
  });

  it("leaves in place what it does not touch, also a space somebody left", () => {
    const boxes = [box(0, 0, 4, 2), box(4, 0, 4, 2), box(8, 5, 4, 2)];
    expect(arrange(boxes, 0, move(1, 0))?.[2]).toEqual(box(8, 5, 4, 2));
  });

  it("does nothing against an edge, alone or first and last", () => {
    expect(arrange([box(0, 0, 12, 4)], 0, move(0, 1))).toBeNull();
    expect(arrange([box(0, 0, 12, 4)], 0, move(-1, -1))).toBeNull();
    expect(arrange(stacked, 0, move(0, -1))).toBeNull();
    expect(arrange(stacked, 2, move(0, 1))).toBeNull();
    expect(arrange(stacked, 1, move(1, 0))).toBeNull();
  });

  it("does nothing without that widget", () => {
    expect(arrange([], 0, move(0, 1))).toBeNull();
  });

  it("lets two that are never seen together keep sharing their box", () => {
    const boxes = [box(0, 0, 12, 2), box(0, 2, 12, 2), box(0, 2, 12, 2)];
    expect(arrange(boxes, 0, move(0, 1))).toEqual([
      box(0, 2, 12, 2),
      box(0, 0, 12, 2),
      box(0, 0, 12, 2),
    ]);
  });
});

describe("resizing a widget", () => {
  it("pushes down what it grows into and brings it back when it shrinks", () => {
    const boxes = [box(0, 0, 6, 2), box(6, 0, 6, 2), box(0, 2, 12, 2)];
    const wider = [box(0, 0, 8, 2), box(6, 2, 6, 2), box(0, 4, 12, 2)];
    expect(arrange(boxes, 0, resize(2, 0))).toEqual(wider);
    expect(arrange(boxes, 0, resize(0, 3))).toEqual([
      box(0, 0, 6, 5),
      box(6, 0, 6, 2),
      box(0, 5, 12, 2),
    ]);
  });

  it("stops at the smallest it draws and at the edge of the grid", () => {
    expect(arrange([box(8, 0, 4, 3)], 0, resize(5, 0))).toBeNull();
    expect(arrange([box(8, 0, 4, 3)], 0, resize(-9, -9))).toEqual([box(8, 0, 2, 1)]);
  });

  it("does not grow one that is already under the smallest when it is narrowed", () => {
    expect(arrange([box(0, 0, 1, 1)], 0, resize(-1, 0))).toBeNull();
  });
});

const widget = (id: string, desktop: ReturnType<typeof box>, extra: object = {}) => ({
  id,
  type: "table",
  typeVersion: 1,
  layout: { phone: { ...desktop, x: 0, w: 12 }, tablet: { ...desktop }, desktop, ...extra },
  options: {},
});
const page = (...widgets: object[]): DocumentObject => ({
  schemaVersion: 3,
  title: "Made up",
  datasets: {},
  models: {},
  variables: {},
  widgets,
});
const layouts = (document: DocumentObject | null) =>
  ((document?.widgets ?? []) as ReturnType<typeof widget>[]).map((one) => one.layout);

/** The boxes that stay when the first one leaves, in the order they were given. */
const without = (...boxes: Box[]): Box[] => {
  const document = page(...boxes.map((one, i) => widget(`w${i}`, one)));
  return layouts(rearranged(document, "w0", () => null))
    .slice(1)
    .map((layout) => layout.desktop);
};

const over = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w;

/** Pages made up always in the same way: 14 widgets in columns, some with a space over them. */
function madeUp(from: number) {
  let seed = from;
  const upTo = (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const made = () => {
    const boxes: Box[] = [];
    for (let n = 0; n < 14; n += 1) {
      const w = [3, 4, 6, 12][upTo(4)] as number;
      const x = upTo(12 / w) * w;
      const under = boxes.filter((one) => over(one, box(x, 0, w, 1)));
      const space = upTo(4) === 0 ? upTo(4) : 0;
      boxes.push(box(x, Math.max(0, ...under.map((one) => one.y + one.h)) + space, w, 1 + upTo(5)));
    }
    return boxes;
  };
  return { upTo, made };
}

describe("one that leaves, by any way out (ADR 0453)", () => {
  it("what was under it comes up to its place", () => {
    expect(without(box(0, 0, 12, 4), box(0, 4, 12, 3), box(0, 7, 12, 2))).toEqual([
      box(0, 0, 12, 3),
      box(0, 3, 12, 2),
    ]);
    // Under only one of the two sides, only that side.
    expect(without(box(6, 0, 6, 4), box(0, 0, 6, 4), box(0, 4, 6, 3), box(6, 4, 6, 3))).toEqual([
      box(0, 0, 6, 4),
      box(0, 4, 6, 3),
      box(6, 0, 6, 3),
    ]);
  });

  it("what also rests on another stays where it is", () => {
    const row = [box(0, 0, 4, 4), box(4, 0, 4, 4), box(8, 0, 4, 4)];
    expect(without(...row, box(0, 4, 12, 6))).toEqual([row[1], row[2], box(0, 4, 12, 6)]);
    // As far as the one that still holds it.
    expect(without(box(0, 0, 6, 4), box(6, 0, 6, 3), box(0, 4, 12, 2))[1]).toEqual(
      box(0, 3, 12, 2),
    );
  });

  it("the space somebody left between two groups stays, whichever side it was taken from", () => {
    const top = box(0, 0, 12, 2);
    // Over the one that leaves, under it, and on both sides: the widest, not the two together.
    expect(without(box(0, 4, 12, 2), top, box(0, 6, 12, 2))[1]).toEqual(box(0, 4, 12, 2));
    expect(without(box(0, 2, 12, 2), top, box(0, 6, 12, 2))[1]).toEqual(box(0, 4, 12, 2));
    expect(without(box(0, 3, 12, 2), top, box(0, 8, 12, 2))[1]).toEqual(box(0, 5, 12, 2));
    // One further down keeps its own.
    expect(without(box(0, 0, 12, 2), box(0, 2, 12, 2), box(0, 7, 12, 2))).toEqual([
      box(0, 0, 12, 2),
      box(0, 5, 12, 2),
    ]);
  });

  it("a space that was only the line of a taller one beside it is not one somebody left", () => {
    const boxes = [
      box(0, 2, 6, 4),
      box(0, 0, 12, 2),
      box(6, 2, 6, 6),
      // On the line that the tall one opens.
      box(0, 8, 6, 4),
      box(6, 8, 6, 4),
    ];
    expect(without(...boxes)).toEqual([boxes[1], boxes[2], box(0, 2, 6, 4), boxes[4]]);
  });

  it("nothing comes up while another with its same box is there, which is seen when it is not", () => {
    const boxes = [box(0, 0, 12, 3), box(0, 0, 12, 3), box(0, 3, 12, 2)];
    expect(without(...boxes)).toEqual([boxes[1], boxes[2]]);
  });

  it("is the same on the three screens, and only in its grid", () => {
    const inside = { parent: { widget: "s", area: "body" } };
    const document = page(
      widget("s", box(0, 0, 12, 9)),
      widget("a", box(0, 0, 12, 2), inside),
      widget("b", box(0, 2, 12, 2), { ...inside, phone: box(0, 2, 12, 5) }),
      widget("c", box(0, 9, 12, 2)),
    );
    const [s, , b, c] = layouts(rearranged(document, "a", () => null));
    expect([b?.phone, b?.tablet, b?.desktop]).toEqual([
      box(0, 0, 12, 5),
      box(0, 0, 12, 2),
      box(0, 0, 12, 2),
    ]);
    expect([s?.desktop, c?.desktop]).toEqual([box(0, 0, 12, 9), box(0, 9, 12, 2)]);
    expect(rearranged(document, "nobody", () => null)).toBe(document);
  });

  it("moving to one side and getting narrower leave no gap either", () => {
    expect(arrange([box(0, 0, 6, 4), box(0, 4, 6, 4)], 0, move(6, 0))).toEqual([
      box(6, 0, 6, 4),
      box(0, 0, 6, 4),
    ]);
    const wide = [box(0, 0, 12, 4), box(0, 4, 6, 4), box(6, 4, 6, 4)];
    const narrow = [box(0, 0, 6, 4), box(0, 4, 6, 4), box(6, 0, 6, 4)];
    expect(arrange(wide, 0, resize(-6, 0))).toEqual(narrow);
    expect(arrange(narrow, 0, resize(6, 0))).toEqual(wide);
  });

  it("going past another keeps the space over both, and coming back leaves the page as it was", () => {
    const boxes = [box(0, 4, 12, 2), box(0, 0, 12, 2), box(0, 6, 12, 2)];
    const past = [box(0, 6, 12, 2), box(0, 0, 12, 2), box(0, 4, 12, 2)];
    expect(arrange(boxes, 0, move(0, 1))).toEqual(past);
    expect(arrange(past, 0, move(0, -1))).toEqual(boxes);
  });

  it("holds in any page: nothing over another, nothing lower, and the rest where it was", () => {
    const { upTo, made } = madeUp(7);
    let moved = 0;
    for (let round = 0; round < 400; round += 1) {
      const boxes = made();
      const at = upTo(boxes.length);
      const gone = boxes[at] as Box;
      const before = boxes.filter((_, i) => i !== at);
      const after = without(gone, ...before);
      // What the one that leaves holds, also through another.
      const held = new Set<Box>();
      for (const one of [...before].sort((a, b) => a.y - b.y)) {
        const below = (other: Box) => over(one, other) && other.y + other.h <= one.y;
        if (below(gone) || [...held].some(below)) held.add(one);
      }
      for (const [i, one] of after.entries()) {
        const was = before[i] as Box;
        expect(one).toEqual({ ...was, y: one.y });
        expect(one.y).toBeLessThanOrEqual(was.y);
        if (!held.has(was)) expect(one.y).toBe(was.y);
        if (one.y < was.y) moved += 1;
        for (const other of after.slice(i + 1)) {
          expect(over(one, other) && one.y < other.y + other.h && other.y < one.y + one.h).toBe(
            false,
          );
        }
      }
    }
    expect(moved).toBeGreaterThan(300);
  });
});

describe("an arrow, on any page (ADR 0454)", () => {
  it("up, closes the space over it or goes past what it touches, never both", () => {
    const { upTo, made } = madeUp(11);
    let [closed, passed] = [0, 0];
    for (let round = 0; round < 400; round += 1) {
      const boxes = made();
      const at = upTo(boxes.length);
      const own = boxes[at] as Box;
      const over_ = boxes.filter((one) => over(one, own) && one.y + one.h <= own.y);
      const space = own.y - Math.max(0, ...over_.map((one) => one.y + one.h));
      const after = arrange(boxes, at, move(0, -1));
      if (after === null) {
        expect(own.y === 0 || space === 0).toBe(true);
        continue;
      }
      const now = after[at] as Box;
      const past = boxes.filter((one, i) => over_.includes(one) && (after[i] as Box).y > now.y);
      if (space > 0) {
        expect(past).toEqual([]);
        expect(now.y).toBe(own.y - space);
        closed += 1;
      } else {
        expect(past.length).toBeGreaterThan(0);
        for (const one of past) expect(one.y + one.h).toBe(own.y);
        passed += 1;
      }
      for (const [i, one] of after.entries()) {
        for (const other of after.slice(i + 1)) {
          expect(over(one, other) && one.y < other.y + other.h && other.y < one.y + one.h).toBe(
            false,
          );
        }
      }
    }
    expect(Math.min(closed, passed)).toBeGreaterThan(50);
  });
});

describe("arranging on the page", () => {
  const two = page(widget("a", box(0, 0, 12, 2)), widget("b", box(0, 2, 12, 2)));

  it("changes the screen looked at, and the tablet while it follows the computer", () => {
    const [a] = layouts(arrangeWidget(two, "a", "desktop", move(0, 1), least));
    expect(a?.desktop).toEqual(box(0, 2, 12, 2));
    expect(a?.tablet).toEqual(box(0, 2, 12, 2));
    expect(a?.phone).toEqual(box(0, 0, 12, 2));
  });

  it("leaves a tablet layout of its own as it is", () => {
    const own = page(
      widget("a", box(0, 0, 12, 2), { tablet: box(0, 0, 6, 2) }),
      widget("b", box(0, 2, 12, 2)),
    );
    const [a] = layouts(arrangeWidget(own, "a", "desktop", move(0, 1), least));
    expect(a?.tablet).toEqual(box(0, 0, 6, 2));
  });

  it("moves only the phone on a phone", () => {
    const [a] = layouts(arrangeWidget(two, "a", "phone", move(0, 1), least));
    expect(a?.phone).toEqual(box(0, 2, 12, 2));
    expect(a?.desktop).toEqual(box(0, 0, 12, 2));
  });

  it("does not move what is in another grid", () => {
    const inside = { parent: { widget: "s", area: "body" } };
    const nested = page(
      widget("s", box(0, 0, 12, 4)),
      widget("a", box(0, 0, 12, 2), inside),
      widget("b", box(0, 2, 12, 2), inside),
    );
    const [s, a] = layouts(arrangeWidget(nested, "a", "desktop", move(0, 1), least));
    expect(s?.desktop).toEqual(box(0, 0, 12, 4));
    expect(a?.desktop).toEqual(box(0, 2, 12, 2));
  });

  it("gives nothing for a widget that is not there, or a page without widgets", () => {
    expect(arrangeWidget(two, "z", "desktop", move(0, 1), least)).toBeNull();
    expect(arrangeWidget({}, "a", "desktop", move(0, 1), least)).toBeNull();
  });

  it("keeps a full page valid after any step", () => {
    // 200 widgets, the most a page takes, in rows of different widths and heights.
    const widgets = Array.from({ length: 200 }, (_, i) =>
      widget(`w${i}`, box((i % 3) * 4, Math.floor(i / 3) * 3, 4, 3 - (i % 2)), {
        phone: box(0, i * 3, 12, 3),
      }),
    );
    let document: DocumentObject = page(...widgets);
    const first = validatePage(document);
    expect(first.ok ? [] : first.problems.slice(0, 3)).toEqual([]);
    const steps = [move(1, 0), move(0, 1), move(0, -1), resize(3, 2), resize(-2, -1), move(-4, 7)];
    let changed = 0;
    for (let n = 0; n < 120; n += 1) {
      const id = `w${(n * 37) % 200}`;
      const screen = n % 4 === 3 ? "phone" : "desktop";
      const next = arrangeWidget(document, id, screen, steps[n % 6] as Arrangement, least);
      if (next === null) continue;
      document = next;
      changed += 1;
      const checked = validatePage(document);
      expect(checked.ok ? [] : checked.problems).toEqual([]);
    }
    expect(changed).toBeGreaterThan(60);
  });
});
