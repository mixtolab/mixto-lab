import { validatePage } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { type Arrangement, arrangeBoxes, arrangeWidget } from "./arrange";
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

  it("reaches over a space left empty", () => {
    const apart = [box(0, 0, 12, 2), box(0, 9, 12, 2)];
    expect(arrange(apart, 0, move(0, 1))).toEqual([box(0, 2, 12, 2), box(0, 0, 12, 2)]);
    expect(arrange(apart, 1, move(0, -1))).toEqual([box(0, 2, 12, 2), box(0, 0, 12, 2)]);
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
