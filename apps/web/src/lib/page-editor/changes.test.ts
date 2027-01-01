import { PAGE_MAX_WIDGETS, type Page, validatePage } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { noChanges, pageChanges } from "./changes";

const box = (y: number) => ({ x: 0, y, w: 12, h: 2 });
const widget = (id: string, at: number, more: Record<string, unknown> = {}) => ({
  id,
  type: "kpi-card",
  typeVersion: 1,
  layout: { phone: box(at * 2), tablet: box(at * 2), desktop: box(at * 2) },
  options: {},
  ...more,
});

const DATASET = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function page(widgets: unknown[], more: Record<string, unknown> = {}): Page {
  const checked = validatePage({
    schemaVersion: 8,
    title: "Orchard",
    datasets: {},
    models: {},
    measures: {},
    variables: {},
    widgets,
    ...more,
  });
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
  return checked.page;
}

describe("what publishing would change", () => {
  it("is nothing between two empty pages, or the same page written in another order", () => {
    expect(noChanges(pageChanges(page([]), page([])))).toBe(true);
    const one = page([widget("a", 0, { title: "Apples", options: { one: 1, two: 2 } })]);
    const same = page([widget("a", 0, { options: { two: 2, one: 1 }, title: "Apples" })]);
    expect(noChanges(pageChanges(one, same))).toBe(true);
  });

  it("says the only widget added or removed, with the name it had", () => {
    const empty = page([]);
    const one = page([widget("a", 0, { title: "Apples" })]);
    const line = { id: "a", title: "Apples", widgetType: "kpi-card", parts: [] };
    expect(pageChanges(empty, one).widgets).toEqual([{ ...line, change: "added" }]);
    expect(pageChanges(one, empty).widgets).toEqual([{ ...line, change: "removed" }]);
  });

  it("says the measures the page has of its own, with what people call them", () => {
    const models = { trees: { id: DATASET } };
    const measure = (label: string, value: string) => ({
      model: "trees",
      label,
      formula: { kind: "value", type: "integer", value },
    });
    const before = page([], { models, measures: { _a: measure("Apples", "1") } });
    const after = page([], { models, measures: { _a: measure("Apples", "2") } });
    const line = { kind: "measure", name: "_a", ref: "Apples" };
    expect(pageChanges(page([], { models }), before).named).toEqual([{ ...line, change: "added" }]);
    expect(pageChanges(before, after).named).toEqual([{ ...line, change: "changed" }]);
    expect(pageChanges(before, page([], { models })).named).toEqual([
      { ...line, change: "removed" },
    ]);
  });

  it("says which parts of a widget changed", () => {
    const before = page([widget("a", 0, { title: "Apples" })]);
    const after = page(
      [
        widget("a", 1, {
          title: "Pears",
          options: { color: "#112233" },
          visibleWhen: [{ kind: "variable_set", name: "fruit" }],
        }),
      ],
      { variables: { fruit: { type: "text", default: null } } },
    );
    expect(pageChanges(before, after).widgets).toEqual([
      {
        id: "a",
        title: "Pears",
        widgetType: "kpi-card",
        change: "changed",
        parts: ["title", "settings", "place", "visibility"],
      },
    ]);
  });

  it("keeps a widget with very many changes as one that changed, not removed and added", () => {
    const options = (value: number) =>
      Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, value]));
    const changes = pageChanges(
      page([widget("a", 0, { options: options(1) })]),
      page([widget("a", 0, { options: options(2) })]),
    );
    expect(changes.widgets.map((w) => [w.change, w.parts])).toEqual([["changed", ["settings"]]]);
  });

  it("says the header, the datasets and the filter values", () => {
    const before = page([], {
      datasets: { sales: { id: DATASET }, stock: { id: DATASET } },
      variables: { fruit: { type: "text", default: null, label: "Fruit" } },
    });
    const after = page([], {
      title: "Orchard, this year",
      description: "Made up",
      datasets: { sales: { id: OTHER }, harvest: { id: DATASET } },
      variables: {},
    });
    const changes = pageChanges(before, after);
    expect(changes.page).toEqual(["title", "description"]);
    expect(changes.named).toEqual([
      { kind: "dataset", name: "sales", ref: OTHER, change: "changed" },
      { kind: "dataset", name: "harvest", ref: DATASET, change: "added" },
      { kind: "dataset", name: "stock", ref: DATASET, change: "removed" },
      { kind: "variable", name: "fruit", ref: "Fruit", change: "removed" },
    ]);
  });

  it("notices a different order in the code, and not one caused by adding or removing", () => {
    const [a, b, c] = [widget("a", 0), widget("b", 1), widget("c", 2)];
    const swapped = pageChanges(page([a, b]), page([b, a]));
    expect([swapped.reordered, swapped.widgets]).toEqual([true, []]);
    expect(pageChanges(page([a, b]), page([c, a, b])).reordered).toBe(false);
    expect(pageChanges(page([a, c, b]), page([a, b])).reordered).toBe(false);
  });

  it("goes over the largest page", () => {
    const many = (title: string) =>
      page(Array.from({ length: PAGE_MAX_WIDGETS }, (_, i) => widget(`w${i}`, i, { title })));
    const changes = pageChanges(many("One"), many("Two"));
    expect(changes.widgets).toHaveLength(PAGE_MAX_WIDGETS);
  });
});
