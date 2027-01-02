import { describe, expect, it } from "vitest";
import { lendControls } from "./beside-controls";
import type { ViewBox, ViewWidget } from "./model";

const widget = (id: string, box: Partial<ViewBox>, rest: Partial<ViewWidget> = {}): ViewWidget => {
  const place = { x: 0, y: 0, w: 12, h: 1, ...box };
  return {
    id,
    type: id,
    title: null,
    layout: { phone: place, tablet: place, desktop: place },
    parent: null,
    areas: null,
    hasData: false,
    status: "ready",
    frame: "card",
    options: {},
    uses: [],
    interactions: [],
    ...rest,
  };
};
const period = widget("period", { w: 4 }, { frame: "bare" });
const city = widget("city", { x: 4, w: 4 }, { frame: "bare" });
const tabs = (box: Partial<ViewBox> = {}) =>
  widget("tabs", { y: 1, h: 4, ...box }, { frame: "plain", areas: ["a"] });
const lent = (...widgets: ViewWidget[]) =>
  lendControls(widgets, new Set(["tabs"])).find((w) => w.id === "tabs")?.beside;

describe("the controls a page has right over its tabs", () => {
  it("go on their line, in the order they are read", () => {
    expect(lent(tabs(), city, period)).toEqual(["period", "city"]);
  });

  it("stay in their row if something else is over the tabs", () => {
    expect(lent(period, widget("figures", { y: 1 }), tabs({ y: 2 }))).toBeUndefined();
    expect(
      lent(widget("figures", {}), widget("late", { y: 1 }, { frame: "bare" }), tabs({ y: 2 })),
    ).toBeUndefined();
  });

  it("stay where they are beside tabs that share their row", () => {
    expect(lent(period, tabs({ x: 4, w: 8 }))).toBeUndefined();
    expect(lent(widget("tall", { w: 4, h: 3 }, { frame: "bare" }), tabs())).toBeUndefined();
  });

  it("stay where they are if on one of the screens something else goes before the tabs", () => {
    const at = (y: number) => ({ x: 0, y, w: 12, h: 1 });
    const figures = widget("figures", { y: 9 });
    const first = { ...figures, layout: { ...figures.layout, phone: at(0) } };
    expect(lent(period, tabs(), figures)).toEqual(["period"]);
    expect(lent(period, tabs(), first)).toBeUndefined();
  });

  it("are not taken out of another container, nor lent to one that does not say they fit", () => {
    const inside = widget("inside", {}, { frame: "bare", parent: { widget: "tabs", area: "a" } });
    expect(lent(inside, tabs())).toBeUndefined();
    expect(lendControls([period, tabs()], new Set()).some((w) => w.beside)).toBe(false);
  });

  it("change nothing on a page without controls, or without anything else", () => {
    expect(lent(tabs({ y: 0 }))).toBeUndefined();
    expect(lendControls([period], new Set(["tabs"]))).toEqual([period]);
    expect(lendControls([], new Set())).toEqual([]);
  });
});
