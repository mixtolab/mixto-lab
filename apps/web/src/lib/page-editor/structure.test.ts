import { validatePage } from "@mixto/core";
import { validatePageWidgets } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { buildWidgetRegistry } from "@/server/widgets";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import { emptyPageDocument } from "./document";
import { setOption } from "./edit-widget";
import { addWidget, type WidgetChoice } from "./insert-widget";
import type { DocumentObject } from "./model";
import { areaOf, areasFor, moveTo, removeWidget, setAreas } from "./structure";
import { dataset, TYPES, typeOf } from "./testing/subjects";

const registry = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
const BEES = dataset(1, "Hives", [
  ["hive", "text"],
  ["honey", "decimal"],
]);
const TREES = dataset(2, "Trees", [
  ["species", "text"],
  ["height", "decimal"],
]);
const CATALOG = { datasets: [BEES, TREES], models: [] };

interface Widget {
  readonly id: string;
  readonly layout: Record<"phone" | "tablet" | "desktop", { y: number; h: number; w: number }>;
  readonly data?: { readonly shape: { readonly filters?: readonly unknown[] } };
}
const widgets = (document: DocumentObject) => document.widgets as Widget[];
const widget = (document: DocumentObject, id: string) =>
  widgets(document).find((one) => one.id === id);
const placeOf = (document: DocumentObject, id: string) =>
  areaOf((widget(document, id) as unknown as Record<string, unknown>) ?? null);

const add = (document: DocumentObject, type: string, choice: Partial<WidgetChoice> = {}) =>
  addWidget(
    document,
    typeOf(type),
    { title: "", typeName: type, dataset: null, fields: {}, ...choice },
    TYPES,
    CATALOG,
  );
const bars = (document: DocumentObject, choice: Partial<WidgetChoice> = {}) =>
  add(document, "bar-chart", {
    dataset: BEES,
    fields: { axis: [{ column: "hive", agg: null }], values: [{ column: "honey", agg: "sum" }] },
    ...choice,
  });
const select = (document: DocumentObject) =>
  add(document, "control-select", {
    dataset: BEES,
    fields: { value: [{ column: "hive", agg: null }] },
  });

/** The page is one the server saves and publishes. */
function expectValid(document: DocumentObject) {
  const page = validatePage(document);
  expect(page.ok ? [] : page.problems).toEqual([]);
  const checked = validatePageWidgets(document, registry);
  expect(checked.ok ? [] : checked.problems).toEqual([]);
}
const areaNames = (document: DocumentObject, id: string) =>
  areasFor(document, id, TYPES).map(({ label }) => label);

/** A page with two tabs, called as whoever builds it calls them. */
const tabbed = () => {
  const page = add(emptyPageDocument("Farm"), "tabs", { title: "Parts" });
  const first = (widget(page, "tabs") as unknown as { options: { tabs: object[] } }).options.tabs;
  const named = [{ ...first[0], label: "Bees" }, { label: "Trees" }];
  return setAreas(page, "tabs", named, TYPES);
};

describe("the areas of a container (ADR 0436)", () => {
  it("are named by whoever builds the page, and each keeps what identifies it", () => {
    const page = bars(tabbed());
    expectValid(page);
    expect(areaNames(page, "bar_chart")).toEqual(["Bees", "Trees"]);
    const [bees, trees] = areasFor(page, "bar_chart", TYPES);
    const moved = moveTo(page, "bar_chart", trees ?? null, TYPES);
    expect(placeOf(moved, "bar_chart")).toEqual({ widget: "tabs", area: trees?.area });
    // With another name and in another order, what was in it is still in it.
    const again = setAreas(
      moved,
      "tabs",
      [
        { id: trees?.area, label: "Forest" },
        { id: bees?.area, label: "Bees" },
      ],
      TYPES,
    );
    expect(placeOf(again, "bar_chart")?.area).toBe(trees?.area);
    expect(areaNames(again, "bar_chart")).toEqual(["Forest", "Bees"]);
    expectValid(again);
  });

  it("one that is removed leaves what it had in the one before it", () => {
    const page = bars(tabbed());
    const [bees, trees] = areasFor(page, "bar_chart", TYPES);
    const moved = moveTo(page, "bar_chart", trees ?? null, TYPES);
    const left = setAreas(moved, "tabs", [{ id: bees?.area, label: "Bees" }], TYPES);
    expect(placeOf(left, "bar_chart")?.area).toBe(bees?.area);
    expectValid(left);
  });

  it("what is added goes to the one in sight, and a container to none", () => {
    const page = tabbed();
    const [, trees] = areasFor(bars(page), "bar_chart", TYPES);
    const inside = trees && { widget: trees.widget, area: trees.area };
    const added = bars(page, { inside });
    expect(placeOf(added, "bar_chart")).toEqual(inside);
    expect(placeOf(add(page, "tabs", { inside }), "tabs_2")).toBeNull();
    expectValid(added);
  });

  it("a bar of controls is only offered to a control", () => {
    const page = bars(select(add(tabbed(), "filter-bar")));
    expect(areasFor(page, "bar_chart", TYPES).map((one) => one.widget)).toEqual(["tabs", "tabs"]);
    expect(areasFor(page, "control_select", TYPES).map((one) => one.widget)).toContain(
      "filter_bar",
    );
    expect(areasFor(page, "tabs", TYPES)).toEqual([]);
  });

  it("going back to the page, it goes after what there is", () => {
    const page = bars(tabbed());
    const [bees] = areasFor(page, "bar_chart", TYPES);
    const back = moveTo(moveTo(page, "bar_chart", bees ?? null, TYPES), "bar_chart", null, TYPES);
    expect(placeOf(back, "bar_chart")).toBeNull();
    const tabs = widget(back, "tabs")?.layout.desktop;
    expect(widget(back, "bar_chart")?.layout.desktop.y).toBe((tabs?.y ?? 0) + (tabs?.h ?? 0));
    expectValid(back);
  });
});

describe("taking a widget out of the page (ADR 0436)", () => {
  const remove = (document: DocumentObject, id: string) =>
    removeWidget(document, id, TYPES, CATALOG);

  it("takes with it the data only it used", () => {
    const one = bars(emptyPageDocument("Farm"));
    const both = add(one, "kpi-card", {
      dataset: TREES,
      fields: { value: [{ column: "height", agg: "avg" }] },
    });
    expect(Object.keys(both.datasets as object)).toEqual(["hives", "trees"]);
    const left = remove(both, "kpi_card");
    expect(Object.keys(left.datasets as object)).toEqual(["hives"]);
    expect(widgets(left)).toEqual(widgets(both).filter((w) => w.id !== "kpi_card"));
    expectValid(left);
  });

  it("a control does not leave its filter behind, where nobody could change it", () => {
    const page = bars(select(emptyPageDocument("Farm")));
    expect(widget(page, "bar_chart")?.data?.shape.filters).toHaveLength(1);
    const left = remove(page, "control_select");
    expect(widget(left, "bar_chart")?.data?.shape.filters ?? []).toEqual([]);
    expect(left.variables).toEqual({});
    expectValid(left);
  });

  it("nor what returned it to its value", () => {
    const page = add(bars(select(emptyPageDocument("Farm"))), "control-active-filters");
    const left = remove(page, "control_select");
    expect(JSON.stringify(left.widgets)).not.toContain("control_select");
    expectValid(left);
  });

  it("a container leaves what it held where it was, and nothing on top of anything", () => {
    let page = bars(bars(bars(tabbed())));
    const [bees, trees] = areasFor(page, "bar_chart", TYPES);
    page = moveTo(page, "bar_chart", bees ?? null, TYPES);
    page = moveTo(page, "bar_chart_2", trees ?? null, TYPES);
    const left = remove(page, "tabs");
    expect(widgets(left).map(({ id }) => id)).toEqual(["bar_chart", "bar_chart_2", "bar_chart_3"]);
    for (const screen of ["phone", "tablet", "desktop"] as const) {
      const rows = widgets(left).map(({ layout }) => layout[screen]);
      const sorted = [...rows].sort((a, b) => a.y - b.y);
      expect(sorted).toEqual(rows);
      sorted.reduce((end, box) => {
        expect(box.y).toBeGreaterThanOrEqual(end);
        return box.y + box.h;
      }, 0);
    }
    expect(widgets(left).every(({ id }) => placeOf(left, id) === null)).toBe(true);
    expectValid(left);
  });

  it("what was under it comes up, on every screen, and the rest stays (ADR 0453)", () => {
    const page = bars(bars(bars(emptyPageDocument("Farm"))));
    const stacked: DocumentObject = {
      ...page,
      widgets: widgets(page).map((one, i) => {
        const box = { x: 0, y: i * 5, w: 12, h: 5 };
        return { ...one, layout: { phone: box, tablet: box, desktop: box } };
      }),
    };
    const left = remove(stacked, "bar_chart_2");
    for (const screen of ["phone", "tablet", "desktop"] as const) {
      expect(widgets(left).map(({ layout }) => layout[screen].y)).toEqual([0, 5]);
    }
    expectValid(left);
  });

  it("one that goes to another place leaves no gap where it was", () => {
    const page = bars(bars(tabbed()));
    const [bees] = areasFor(page, "bar_chart", TYPES);
    const all = { x: 0, y: 0, w: 12, h: 5 };
    const stacked: DocumentObject = {
      ...page,
      widgets: widgets(page).map((one, i) => {
        const box = { ...all, y: i * 5 };
        return { ...one, layout: { phone: box, tablet: box, desktop: box } };
      }),
    };
    const next = moveTo(stacked, "bar_chart", bees ?? null, TYPES);
    expect(widget(next, "bar_chart_2")?.layout.desktop.y).toBe(5);
    expectValid(next);
  });

  it("a container that measured more than what it held leaves no gap", () => {
    const page = bars(tabbed());
    const tall: DocumentObject = {
      ...page,
      widgets: widgets(page).map((one, i) => {
        const box = { x: 0, y: i * 20, w: 12, h: i === 0 ? 20 : 5 };
        return { ...one, layout: { phone: box, tablet: box, desktop: box } };
      }),
    };
    expect(widget(remove(tall, "tabs"), "bar_chart")?.layout.desktop.y).toBe(0);
  });

  it("one that is being written as text, still without its box, stays as it was", () => {
    const page = bars(tabbed());
    const [bees] = areasFor(page, "bar_chart", TYPES);
    const half: DocumentObject = {
      ...page,
      widgets: widgets(page).map((one) =>
        one.id === "bar_chart" ? { ...one, layout: { parent: bees } } : one,
      ),
    };
    expect(widget(remove(half, "tabs"), "bar_chart")?.layout).toEqual({});
    expect(widgets(remove({ ...half, widgets: [{ id: "bar_chart" }] }, "bar_chart"))).toEqual([]);
  });

  it("changes nothing of a page without it", () => {
    const page = bars(emptyPageDocument("Farm"));
    expect(remove(page, "nothing")).toBe(page);
    expect(setOption(page, "bar_chart", "nothing", null, null)).toBeDefined();
  });
});
