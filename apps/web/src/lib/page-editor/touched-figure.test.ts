import { validatePage } from "@mixto/core";
import { validatePageWidgets } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { editorWidgetTypes } from "@/server/page-editor";
import { buildWidgetRegistry } from "@/server/widgets";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import { emptyPageDocument } from "./document";
import { modelChoiceOf, removeField, setModelField, setOption } from "./edit-widget";
import { filterControls, filterTargets } from "./filters";
import type { DocumentObject, EditorDataset, EditorModel, EditorModelField } from "./model";
import { inTheModel } from "./page-measures";
import { changeType } from "./place-field";
import { drawTouched, followTouched, touchTargets } from "./touched-figure";

const registry = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
const TYPES = editorWidgetTypes(registry);
const typeOf = (name: string) => {
  const found = TYPES.find((t) => t.type === name);
  if (!found) throw new Error(name);
  return found;
};
const LOANS: EditorDataset = {
  id: "0197a000-0000-7000-8000-000000000001",
  name: "Invented loans",
  columns: [
    { name: "month", type: "date", label: null },
    { name: "loans", type: "integer", label: "Loans" },
    { name: "late", type: "integer", label: null },
    { name: "fines", type: "decimal", label: null },
  ],
  parameters: [],
};
const CATALOG = { types: TYPES, datasets: [LOANS], models: [] };
const sum = (name: string) => ({ name, agg: "sum", field: name });
const rate = { name: "rate", op: "ratio", numerator: "late", denominator: "loans" };

const box = (y: number, h: number) => ({ x: 0, y, w: 12, h });
const layout = (y: number, h: number) => ({
  phone: box(y, h),
  tablet: box(y, h),
  desktop: box(y, h),
});
const row = (values: readonly string[]) => ({
  id: "row",
  type: "kpi-row",
  typeVersion: typeOf("kpi-row").version,
  layout: layout(0, 1),
  options: { indicators: [{}, { label: "Out of time" }] },
  data: {
    dataset: "loans",
    params: {},
    shape: { measures: ["loans", "late", "fines"].map(sum), calculated: [rate] },
    slots: { values },
  },
});
const line = (id: string, y: number, rest: object = {}, title = "How it goes") => ({
  id,
  type: "line-chart",
  typeVersion: typeOf("line-chart").version,
  title,
  layout: layout(y, 3),
  options: { names: ["Lent"], colors: ["chart2"], format: "currency", decimals: 1, area: "filled" },
  data: {
    dataset: "loans",
    params: {},
    shape: {
      groupBy: ["month"],
      measures: [sum("loans")],
      sort: [{ field: "month", direction: "asc" }],
    },
    slots: { axis: ["month"], values: ["loans"] },
    ...rest,
  },
});
const page = (...widgets: object[]): DocumentObject => ({
  ...emptyPageDocument("Loans"),
  datasets: { loans: { id: LOANS.id } },
  widgets,
});
const problemsOf = (document: DocumentObject) => {
  const result = validatePage(document);
  if (!result.ok) return result.problems;
  const widgets = validatePageWidgets(document, registry);
  return widgets.ok ? [] : widgets.problems;
};
const draw = (document: DocumentObject, target: string, on = true) =>
  drawTouched(document, "row", target, on, "Chosen figure", CATALOG);
const widget = (document: DocumentObject, id: string) =>
  (document.widgets as Record<string, unknown>[]).find((one) => one.id === id) as {
    data: {
      shape: { measures?: { name: string }[]; calculated?: { name: string }[] };
      slots: Record<string, unknown[]>;
    };
    interactions?: unknown[];
    options: Record<string, unknown>;
  };
const named = (list: readonly { name: string }[] | undefined) => (list ?? []).map((o) => o.name);

describe("touching a figure draws it", () => {
  const start = page(row(["loans", "late", "rate"]), line("line", 1));

  it("offers what draws one figure of the same data, and says why not the rest", () => {
    const two = line("two", 4, {
      shape: { groupBy: ["month"], measures: [sum("loans"), sum("late")] },
      slots: { axis: ["month"], values: ["loans", "late"] },
    });
    const other = line("other", 7, {
      shape: { groupBy: ["month"], measures: [{ name: "late", agg: "avg", field: "late" }] },
      slots: { axis: ["month"], values: ["late"] },
    });
    const document = page(row(["loans", "late", "rate"]), line("line", 1), two, other);
    expect(touchTargets(document, "row", CATALOG)?.map(({ id, on, why }) => [id, on, why])).toEqual(
      [
        ["line", false, null],
        ["two", false, "several"],
        ["other", false, "clash"],
      ],
    );
    expect(draw(document, "two")).toBe(document);
  });

  it("is only of a row with more than one figure", () => {
    expect(touchTargets(start, "line", CATALOG)).toBeNull();
    expect(touchTargets(page(row(["loans"]), line("line", 1)), "row", CATALOG)).toBeNull();
    expect(touchTargets(page(row(["loans", "late"])), "row", CATALOG)).toEqual([]);
  });

  it("connects them with a page that is valid, and opens on what it was drawing", () => {
    expect(problemsOf(start)).toEqual([]);
    const next = draw(start, "line");
    expect(problemsOf(next)).toEqual([]);
    expect(next.variables).toEqual({
      chosen_figure: {
        type: "field",
        label: "Chosen figure",
        default: "loans",
        choices: [
          { field: "loans", label: "Loans" },
          { field: "late", label: "Out of time" },
          { field: "rate", label: "rate" },
        ],
      },
    });
    expect(widget(next, "row").interactions).toEqual([
      { on: "select", action: "set_variable", variable: "chosen_figure" },
    ]);
    const { data, options } = widget(next, "line");
    expect(data.slots.values).toEqual([{ kind: "variable", name: "chosen_figure" }]);
    expect(named(data.shape.measures)).toEqual(["loans", "late"]);
    expect(named(data.shape.calculated)).toEqual(["rate"]);
    // What was only of the figure it drew goes; its color stays.
    expect(options).toEqual({ colors: ["chart2"], area: "filled" });
    expect(touchTargets(next, "row", CATALOG)?.[0]?.on).toBe(true);
  });

  it("leaves the page as it was when it is unticked", () => {
    const back = draw(draw(start, "line"), "line", false);
    expect(problemsOf(back)).toEqual([]);
    expect(widget(back, "line").data).toEqual(widget(start, "line").data);
    expect(widget(back, "row")).toEqual(widget(start, "row"));
    expect(back.variables).toEqual({});
  });

  it("keeps the variable while something else still draws it", () => {
    const both = page(row(["loans", "late"]), line("line", 1), line("more", 4));
    const on = draw(draw(both, "line"), "more");
    expect(Object.keys(on.variables as object)).toEqual(["chosen_figure"]);
    const one = draw(on, "line", false);
    expect(Object.keys(one.variables as object)).toEqual(["chosen_figure"]);
    expect(widget(one, "row").interactions).toHaveLength(1);
    expect(problemsOf(one)).toEqual([]);
  });

  it("follows the row while it changes: one less, one more and another name", () => {
    const on = draw(start, "line");
    const less = removeField(on, "row", typeOf("kpi-row"), "values", 2);
    const followed = followTouched(on, less, CATALOG);
    expect(problemsOf(followed)).toEqual([]);
    const choices = (document: DocumentObject) =>
      (
        document.variables as Record<
          string,
          { choices: { field: string; label: string }[]; default: string }
        >
      ).chosen_figure;
    expect(choices(followed)?.choices.map((one) => one.field)).toEqual(["loans", "late"]);
    expect(named(widget(followed, "line").data.shape.calculated)).toEqual([]);

    const more = structuredClone(followed);
    widget(more, "row").data.slots.values?.push("fines");
    const again = followTouched(followed, more, CATALOG);
    expect(problemsOf(again)).toEqual([]);
    expect(choices(again)?.choices.at(-1)).toEqual({ field: "fines", label: "fines" });
    expect(named(widget(again, "line").data.shape.measures)).toEqual(["loans", "late", "fines"]);

    const names = [{ label: "All of them" }, { label: "Out of time" }, {}];
    const renamed = setOption(again, "row", "indicators", names, []);
    expect(choices(followTouched(again, renamed, CATALOG))?.choices[0]?.label).toBe("All of them");
    // The figure it opened on goes away: it opens on the first one that is left.
    const first = removeField(again, "row", typeOf("kpi-row"), "values", 0);
    const opens = followTouched(again, first, CATALOG);
    expect(problemsOf(opens)).toEqual([]);
    expect(choices(opens)?.default).toBe("late");
  });

  it("does not touch what did not change, nor a name written in the code", () => {
    const on = draw(start, "line");
    expect(followTouched(on, on, CATALOG)).toBe(on);
    const moved = structuredClone(on);
    Object.assign(widget(moved, "row"), { layout: layout(9, 1) });
    (moved.variables as Record<string, { choices: { label: string }[] }>).chosen_figure = {
      ...(moved.variables as Record<string, { choices: { label: string }[] }>).chosen_figure,
      choices: [{ field: "loans", label: "By hand" }] as never,
    };
    expect(followTouched(on, moved, CATALOG)).toBe(moved);
  });

  it("is still a figure that the filters of the page filter", () => {
    const on = draw(start, "line");
    expect(filterControls(on)).toEqual([]);
    const control = {
      id: "zone",
      type: "control-select",
      typeVersion: typeOf("control-select").version,
      layout: layout(20, 1),
      options: {},
      interactions: [{ on: "change", action: "set_variable", variable: "month" }],
      filtersBy: { dataset: "loans", column: "month" },
    };
    const filtered: DocumentObject = {
      ...on,
      variables: {
        ...(on.variables as object),
        month: { type: "text", label: "M", default: null },
      },
      widgets: [...(on.widgets as unknown[]), control],
    };
    const [found] = filterControls(filtered);
    if (!found) throw new Error("no control");
    const targets = filterTargets(filtered, found, { datasets: [LOANS], models: [] });
    expect(targets.map((one) => one.id)).toEqual(["row", "line"]);
  });
});

describe("touching a figure draws it, over a data model (ADR 0438)", () => {
  const field = (
    name: string,
    role: "measure" | "dimension",
    tables: readonly string[],
    label = name,
  ): EditorModelField => ({
    name,
    role,
    label,
    description: null,
    levels: role === "dimension" ? [{ name: "day", label: null, type: "date" }] : [],
    levelRequired: false,
    money: false,
    type: role === "dimension" ? "date" : "decimal",
    tables,
    columns: role === "dimension" ? tables.map((table) => ({ table, column: name })) : [],
    // What the model says each measure can be cut by.
    ...(role === "measure"
      ? { cuts: tables.includes("loans") ? { month: [{ datasetId: "l", column: "month" }] } : {} }
      : {}),
  });
  const MODEL: EditorModel = {
    id: "0197a000-0000-7000-8000-0000000000aa",
    name: "Library",
    fields: [
      field("lent", "measure", ["loans"], "Lent"),
      field("late", "measure", ["loans"]),
      field("visits", "measure", ["doors"], "Visits"),
      field("month", "dimension", ["loans"]),
    ],
    currencies: [],
    tables: [
      { name: "loans", label: null, description: null, datasetId: "l", reaches: [] },
      { name: "doors", label: null, description: null, datasetId: "d", reaches: [] },
    ],
  };
  const CATALOG = { types: TYPES, datasets: [], models: [MODEL] };
  const own = { kind: "measure", table: "loans", column: "fines", agg: "sum" } as const;
  const figures = (values: readonly string[], more: object = {}) => {
    const { data: _data, ...rest } = row([]);
    return {
      ...rest,
      modelData: { model: "library", measures: values, slots: { values }, ...more },
    };
  };
  const curve = (id: string, y: number, more: object = {}) => {
    const { data: _data, ...rest } = line(id, y);
    return {
      ...rest,
      modelData: {
        model: "library",
        measures: ["lent"],
        by: [{ dimension: "month", level: "day" }],
        sort: [{ field: "lent", direction: "desc" }],
        slots: { axis: ["month"], values: ["lent"] },
        ...more,
      },
    };
  };
  const over = (...widgets: object[]): DocumentObject => ({
    ...emptyPageDocument("Library"),
    models: { library: { id: MODEL.id } },
    widgets,
  });
  const draw = (document: DocumentObject, target: string, on = true) =>
    drawTouched(document, "row", target, on, "Chosen figure", CATALOG);
  const asked = (document: DocumentObject, id: string) =>
    (widget(document, id) as unknown as { modelData: Record<string, unknown> }).modelData;
  const variable = { kind: "variable", name: "chosen_figure" };
  const start = over(figures(["lent", "late"]), curve("line", 1));

  it("connects a row with what is cut of the same model, and unticking leaves it as it was", () => {
    expect(problemsOf(start)).toEqual([]);
    expect(touchTargets(start, "row", CATALOG)).toEqual([
      { id: "line", title: "How it goes", widgetType: "line-chart", on: false, why: null },
    ]);
    const next = draw(start, "line");
    expect(problemsOf(next)).toEqual([]);
    expect(next.variables).toEqual({
      chosen_figure: {
        type: "field",
        label: "Chosen figure",
        default: "lent",
        choices: [
          { field: "lent", label: "Lent" },
          { field: "late", label: "Out of time" },
        ],
      },
    });
    expect(asked(next, "line")).toEqual({
      model: "library",
      measures: ["lent", "late"],
      by: [{ dimension: "month", level: "day" }],
      sort: [{ field: variable, direction: "desc" }],
      slots: { axis: ["month"], values: [variable] },
    });
    expect(widget(next, "line").options).toEqual({ colors: ["chart2"], area: "filled" });

    const back = draw(next, "line", false);
    expect(problemsOf(back)).toEqual([]);
    expect(asked(back, "line")).toEqual(asked(start, "line"));
    expect(widget(back, "row")).toEqual(widget(start, "row"));
    expect(back.variables).toEqual({});
  });

  it("takes with it a column only the row brings, and follows the row while it changes", () => {
    const document = over(
      figures(["lent", "_fines"], { columns: { _fines: own } }),
      curve("line", 1),
    );
    const on = draw(document, "line");
    expect(problemsOf(on)).toEqual([]);
    expect(asked(on, "line")).toMatchObject({
      measures: ["lent", "_fines"],
      columns: { _fines: own },
    });
    const more = structuredClone(on);
    Object.assign(asked(more, "row"), {
      measures: ["lent", "_fines", "late"],
      slots: { values: ["lent", "_fines", "late"] },
    });
    const grown = followTouched(on, more, CATALOG);
    expect(problemsOf(grown)).toEqual([]);
    expect(asked(grown, "line").measures).toEqual(["lent", "_fines", "late"]);
    const less = followTouched(
      grown,
      removeField(grown, "row", typeOf("kpi-row"), "values", 1),
      CATALOG,
    );
    expect(problemsOf(less)).toEqual([]);
    expect(asked(less, "line").measures).toEqual(["lent", "late"]);
    expect(asked(less, "line")).not.toHaveProperty("columns");
  });

  it("says which figure nothing joins with what the chart is cut by", () => {
    const document = over(figures(["lent", "visits"]), curve("line", 1));
    expect(touchTargets(document, "row", CATALOG)?.[0]).toMatchObject({
      why: "apart",
      // As the row calls it.
      figure: "Out of time",
    });
    expect(draw(document, "line")).toBe(document);
    const other = { ...curve("line", 1, { model: "another" }) };
    expect(touchTargets(over(figures(["lent", "late"]), other), "row", CATALOG)).toEqual([]);
  });

  it("changing something else of the chart keeps the chosen figure", () => {
    const on = draw(start, "line");
    const choice = modelChoiceOf(on, widget(on, "line") as never, MODEL);
    if (choice === null) throw new Error("no choice");
    const monthly = setModelField(
      on,
      "line",
      typeOf("line-chart"),
      choice,
      "axis",
      0,
      "month",
      "day",
    );
    expect(asked(monthly, "line")).toEqual(asked(on, "line"));
    const source = { kind: "model", model: MODEL } as const;
    const bars = changeType(on, "line", typeOf("line-chart"), typeOf("bar-chart"), source, "Bars");
    if (bars === null) throw new Error("no bars");
    expect(problemsOf(bars)).toEqual([]);
    expect(asked(bars, "line")).toMatchObject({
      measures: ["lent", "late"],
      sort: [{ field: variable, direction: "desc" }],
    });
    expect(JSON.stringify(asked(bars, "line").slots)).toContain(JSON.stringify(variable));
  });

  it("takes out of a place everything its variable could choose", () => {
    const table = (values: readonly unknown[]) => ({
      id: "line",
      type: "table",
      typeVersion: typeOf("table").version,
      layout: layout(1, 3),
      options: {},
      modelData: {
        model: "library",
        measures: ["lent", "late", "visits"],
        by: [{ dimension: "month" }],
        sort: [{ field: variable, direction: "desc" }],
        slots: { columns: values },
      },
    });
    const document = {
      ...over(figures(["lent", "late"]), table(["month", "visits", variable])),
      variables: {
        chosen_figure: {
          type: "field",
          label: "Chosen",
          default: "lent",
          choices: [{ field: "lent" }, { field: "late" }],
        },
      },
    };
    expect(problemsOf(document)).toEqual([]);
    const less = removeField(document, "line", typeOf("table"), "columns", 2);
    expect(problemsOf(less)).toEqual([]);
    expect(asked(less, "line").measures).toEqual(["visits"]);
    expect(asked(less, "line")).not.toHaveProperty("sort");
  });

  it("a measure of the page that goes to the model is also so among what can be chosen", () => {
    const on = draw(start, "line");
    const inside = inTheModel(on, { late: "overdue" });
    expect(inside.variables).toMatchObject({
      chosen_figure: { default: "lent", choices: [{ field: "lent" }, { field: "overdue" }] },
    });
    expect(problemsOf(inside)).toEqual([]);
  });
});
