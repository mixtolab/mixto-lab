import { validatePage } from "@mixto/core";
import { validatePageWidgets } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { editorWidgetTypes } from "@/server/page-editor";
import { buildWidgetRegistry } from "@/server/widgets";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import { emptyPageDocument } from "./document";
import {
  connect,
  filterControls,
  filterTargets,
  hasFigures,
  idleControls,
  startWith,
} from "./filters";
import { addWidget, type WidgetChoice } from "./insert-widget";
import type { DocumentObject, EditorDataset, EditorModel } from "./model";

const registry = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
const TYPES = editorWidgetTypes(registry);

const column = (name: string, type: EditorDataset["columns"][number]["type"]) => ({
  name,
  type,
  label: null,
});
const SALES: EditorDataset = {
  id: "0197a000-0000-7000-8000-000000000001",
  name: "Invented sales",
  columns: [
    column("zone", "text"),
    column("shop", "text"),
    column("day", "date"),
    column("number", "integer"),
    column("amount", "decimal"),
  ],
  parameters: [],
};
const STOCK: EditorDataset = {
  id: "0197a000-0000-7000-8000-000000000002",
  name: "Invented stock",
  columns: [column("zone", "text"), column("units", "integer")],
  parameters: [],
};
const OTHER: EditorDataset = {
  id: "0197a000-0000-7000-8000-000000000003",
  name: "Invented visits",
  columns: [column("visits", "integer")],
  parameters: [],
};
const CATALOG = { datasets: [SALES, STOCK, OTHER], models: [] as EditorModel[] };

const typeOf = (name: string) => {
  const found = TYPES.find((t) => t.type === name);
  if (!found) throw new Error(name);
  return found;
};

function add(
  document: DocumentObject,
  type: string,
  choice: Partial<WidgetChoice> = {},
): DocumentObject {
  return addWidget(
    document,
    typeOf(type),
    { title: "", typeName: type, dataset: null, fields: {}, ...choice },
    TYPES,
    CATALOG,
  );
}

const sum = (field: string) => ({ column: field, agg: "sum" as const });
const by = (field: string) => ({ column: field, agg: null });
const card = (document: DocumentObject, dataset = SALES, field = "amount") =>
  add(document, "kpi-card", { dataset, fields: { value: [sum(field)] } });
const bars = (document: DocumentObject) =>
  add(document, "bar-chart", {
    dataset: SALES,
    fields: { axis: [by("zone")], values: [sum("amount")] },
  });
const select = (document: DocumentObject, field = "zone", type = "control-select") =>
  add(document, type, { dataset: SALES, fields: { value: [by(field)] } });
const dates = (document: DocumentObject) =>
  add(document, "control-date-range", { filters: { dataset: SALES, column: "day" } });

interface Widget {
  readonly id: string;
  readonly type: string;
  readonly filtersBy?: unknown;
  readonly data?: {
    readonly shape?: { readonly filters?: unknown[] };
    readonly compare?: { readonly against: unknown };
    readonly extra?: Record<string, { shape: { filters?: unknown[] } }>;
  };
  readonly interactions?: Record<string, unknown>[];
}
const widgets = (document: DocumentObject) => document.widgets as Widget[];
const rulesOf = (document: DocumentObject, id: string) =>
  widgets(document).find((w) => w.id === id)?.data?.shape?.filters ?? [];
const rule = (field: string, name: string, op = "eq") => ({
  field,
  op,
  value: { kind: "variable", name },
});

/** The page is one the server saves and publishes: the document and the widget types accept it. */
function expectValid(document: DocumentObject) {
  const page = validatePage(document);
  expect(page.ok ? [] : page.problems).toEqual([]);
  const checked = validatePageWidgets(document, registry);
  expect(checked.ok ? [] : checked.problems).toEqual([]);
}

describe("a filter added from the gallery (issue 84)", () => {
  it.each(["control-select", "control-segmented"])(
    "%s filters the widgets of its data, added before it",
    (type) => {
      const document = select(bars(card(emptyPageDocument("P"))), "zone", type);
      expectValid(document);
      expect(rulesOf(document, "kpi_card")).toEqual([rule("zone", type.replace("-", "_"))]);
      expect(rulesOf(document, "bar_chart")).toEqual([rule("zone", type.replace("-", "_"))]);
    },
  );

  it("and those added after it, with their totals", () => {
    const document = add(bars(card(select(emptyPageDocument("P")))), "table", {
      dataset: SALES,
      fields: { columns: [by("shop"), sum("amount")] },
    });
    expectValid(document);
    const expected = [rule("zone", "control_select")];
    expect(rulesOf(document, "kpi_card")).toEqual(expected);
    expect(rulesOf(document, "bar_chart")).toEqual(expected);
    expect(rulesOf(document, "table")).toEqual(expected);
    const extras = Object.values(
      widgets(document).find((w) => w.id === "table")?.data?.extra ?? {},
    );
    expect(extras.length).toBeGreaterThan(0);
    for (const extra of extras) expect(extra.shape.filters).toEqual(expected);
  });

  it("does not filter its own options", () => {
    const document = card(select(card(emptyPageDocument("P"))));
    expect(rulesOf(document, "control_select")).toEqual([]);
  });

  it("leaves another dataset unticked, even with a column of the same name", () => {
    let document = card(emptyPageDocument("P"), STOCK, "units");
    document = select(card(document, OTHER, "visits"));
    document = card(document, STOCK, "units");
    for (const widget of widgets(document)) expect(rulesOf(document, widget.id)).toEqual([]);
    const [control] = filterControls(document);
    if (!control) throw new Error("no control");
    expect(
      filterTargets(document, control, CATALOG).map((t) => [t.id, t.on, t.match, t.column]),
    ).toEqual([
      ["kpi_card", false, false, "zone"],
      ["kpi_card_2", false, false, null],
      ["kpi_card_3", false, false, "zone"],
    ]);

    const ticked = connect(document, control.id, "kpi_card", true, CATALOG);
    if (!ticked) throw new Error("rejected");
    expectValid(ticked);
    expect(rulesOf(ticked, "kpi_card")).toEqual([rule("zone", "control_select")]);
  });

  it("keeps a widget unticked, whatever is added afterwards", () => {
    let document = select(bars(card(emptyPageDocument("P"))));
    document = connect(document, "control_select", "kpi_card", false, CATALOG) ?? document;
    document = select(card(document), "shop");
    expect(rulesOf(document, "kpi_card")).toEqual([rule("shop", "control_select_2")]);
    expect(rulesOf(document, "bar_chart")).toHaveLength(2);
    expectValid(document);
  });

  it("unticking leaves the widget as it was before the control", () => {
    const before = card(emptyPageDocument("P"));
    const after = connect(select(before), "control_select", "kpi_card", false, CATALOG);
    expect(widgets(after ?? {})[0]?.data).toEqual(widgets(before)[0]?.data);
  });

  it("two controls never share a variable", () => {
    const document = select(select(card(emptyPageDocument("P"))), "shop");
    expect(Object.keys(document.variables as object)).toEqual([
      "control_select",
      "control_select_2",
    ]);
    expect(rulesOf(document, "kpi_card")).toEqual([
      rule("zone", "control_select"),
      rule("shop", "control_select_2"),
    ]);
    expectValid(document);
  });

  it("writes a number for a column of numbers", () => {
    const document = select(card(emptyPageDocument("P")), "number");
    expect((document.variables as Record<string, { type: string }>).control_select?.type).toBe(
      "number",
    );
    expectValid(document);
  });

  it.each(["before", "after"])("the date range filters its date column, added %s", (when) => {
    const empty = emptyPageDocument("P");
    const document =
      when === "before" ? card(dates(card(empty, STOCK, "units"))) : dates(card(empty));
    expectValid(document);
    const own = widgets(document).filter(
      (w) => w.type === "kpi-card" && rulesOf(document, w.id).length > 0,
    );
    expect(own).toHaveLength(1);
    expect(rulesOf(document, own[0]?.id ?? "")).toEqual([
      rule("day", "control_date_range", "between"),
    ]);
  });

  it("the comparison control takes the widgets that compare, without changing their figure", () => {
    const sales: EditorDataset = {
      ...SALES,
      parameters: [
        {
          name: "period",
          type: "date_range",
          itemType: null,
          needsValue: true,
          hasDefault: false,
          label: null,
          choices: [],
        },
      ],
    };
    const compared = (document: DocumentObject) =>
      add(document, "kpi-card", {
        dataset: sales,
        fields: { value: [sum("amount")] },
        compare: { against: "previous_year", rangeParam: "period" },
      });
    const document = compared(add(compared(emptyPageDocument("P")), "control-comparison"));
    expectValid(document);
    expect((document.variables as Record<string, unknown>).control_comparison).toMatchObject({
      default: { kind: "previous_year" },
    });
    for (const id of ["kpi_card", "kpi_card_2"]) {
      const widget = widgets(document).find((w) => w.id === id);
      expect(widget?.data?.compare?.against).toEqual({
        kind: "variable",
        name: "control_comparison",
      });
    }
    const back = connect(document, "control_comparison", "kpi_card", false, CATALOG);
    expect(widgets(back ?? {})[0]?.data?.compare?.against).toEqual({ kind: "previous_year" });
  });

  it("the active filters show every control, added before or after them", () => {
    let document = add(select(emptyPageDocument("P")), "control-active-filters");
    document = dates(document);
    expectValid(document);
    const bar = widgets(document).find((w) => w.type === "control-active-filters");
    expect(bar?.interactions).toEqual([
      {
        on: "clear",
        action: "clear_variables",
        variables: ["control_select", "control_date_range"],
      },
    ]);
  });

  it("starts with what is chosen on the page, and with nothing (ADR 0434)", () => {
    const page = dates(card(emptyPageDocument("P")));
    const [control] = filterControls(page);
    const name = control?.variable ?? "";
    const started = (document: DocumentObject | null) =>
      (document?.variables as Record<string, { default: unknown }> | undefined)?.[name]?.default;
    const month = { kind: "relative", preset: "this_month", days: null, previous: true } as const;
    const next = startWith(page, name, month);
    expect(started(next)).toEqual(month);
    expect(next?.widgets).toEqual(page.widgets);
    expect(started(startWith(next ?? page, name, null))).toBeNull();
    // What that variable cannot be is not written, and one that is not there does not appear.
    expect(startWith(page, name, "Norte")).toBeNull();
    expect(startWith(page, "other", null)).toBeNull();
  });

  it("that they filter nothing is only news in a page with something to filter", () => {
    const alone = select(emptyPageDocument("P"));
    expect([hasFigures(alone), idleControls(alone).length]).toEqual([false, 1]);
    expect(hasFigures(card(alone))).toBe(true);
  });

  it("names the controls that filter nothing", () => {
    const granularity = add(card(emptyPageDocument("P")), "control-granularity");
    expect(idleControls(granularity).map((c) => c.id)).toEqual(["control_granularity"]);
    const lonely = select(card(emptyPageDocument("P"), OTHER, "visits"));
    expect(idleControls(lonely).map((c) => c.id)).toEqual(["control_select"]);
    expect(idleControls(card(lonely))).toEqual([]);
  });

  it("changes nothing of a saved page on adding a widget", () => {
    // What the gallery saved until now: the control and its variable, without rules.
    const { measures: _measures, ...old } = select(emptyPageDocument("P"));
    const [control] = widgets(old);
    const { filtersBy: _filtersBy, ...plain } = control as Widget;
    const saved = { ...old, schemaVersion: 4, widgets: [plain] };
    const next = bars(card(saved));
    const { layout: _moved, ...kept } = plain as Widget & { layout: unknown };
    expect(widgets(next)[0]).toMatchObject(kept);
    expect(widgets(next)[0]?.filtersBy).toBeUndefined();
    expect(rulesOf(next, "kpi_card")).toEqual([]);
    expect(rulesOf(next, "bar_chart")).toEqual([]);
    expect(idleControls(next).map((c) => c.id)).toEqual(["control_select"]);
    // Ticking it in the editor connects it, and from then on it is followed.
    const ticked = connect(next, "control_select", "kpi_card", true, CATALOG);
    expect(rulesOf(card(ticked ?? {}), "kpi_card_2")).toEqual([rule("zone", "control_select")]);
  });
});

const parameter = (
  name: string,
  type: "text" | "date_range",
  value?: unknown,
): EditorDataset["parameters"][number] => ({
  name,
  type,
  itemType: null,
  needsValue: value === undefined,
  hasDefault: value !== undefined,
  ...(value === undefined ? {} : { default: value }),
  label: null,
  choices: [],
});

const LAST_WEEK = { kind: "relative", preset: "last_days", days: 7, previous: false };

interface Bound extends Widget {
  readonly data?: Widget["data"] & {
    readonly params: Record<string, { kind: string; name: string }>;
  };
}
const boundTo = (document: DocumentObject, id: string, name: string) =>
  (widgets(document) as Bound[]).find((w) => w.id === id)?.data?.params[name]?.name;
const writtenBy = (document: DocumentObject, id: string) =>
  String(widgets(document).find((w) => w.id === id)?.interactions?.[0]?.variable);
const variablesOf = (document: DocumentObject) =>
  document.variables as Record<string, { default: unknown }>;

/** Adds with the parameterised dataset in the catalogue. */
function addOver(
  dataset: EditorDataset,
  document: DocumentObject,
  type: string,
  choice: Partial<WidgetChoice> = {},
) {
  return addWidget(
    document,
    typeOf(type),
    { title: "", typeName: type, dataset: null, fields: {}, ...choice },
    TYPES,
    { datasets: [dataset], models: [] },
  );
}

describe("a filter over a dataset with parameters (issue 84)", () => {
  const over = (...parameters: EditorDataset["parameters"]) => ({ ...SALES, parameters });
  const figure = (dataset: EditorDataset, document: DocumentObject, values = {}) =>
    addOver(dataset, document, "kpi-card", {
      dataset,
      fields: { value: [sum("amount")] },
      values,
    });
  const range = (dataset: EditorDataset, document: DocumentObject) =>
    addOver(dataset, document, "control-date-range", { filters: { dataset, column: "day" } });
  const chooser = (dataset: EditorDataset, document: DocumentObject) =>
    addOver(dataset, document, "control-select", { dataset, fields: { value: [by("zone")] } });

  it.each(["before", "after"])("a required period, with the date range added %s", (when) => {
    const dataset = over(parameter("period", "date_range"));
    const empty = emptyPageDocument("P");
    const document =
      when === "before"
        ? figure(dataset, range(dataset, empty))
        : range(dataset, figure(dataset, empty));
    expectValid(document);
    const variable = writtenBy(document, "control_date_range");
    expect(boundTo(document, "kpi_card", "period")).toBe(variable);
    // It never starts empty: the widget would not load.
    expect(variablesOf(document)[variable]?.default).toMatchObject({
      preset: "last_days",
    });
    expect(Object.keys(variablesOf(document))).toEqual([variable]);
    // The parameter does the filtering: a column rule on top would cut twice.
    expect(rulesOf(document, "kpi_card")).toEqual([]);
  });

  it.each(["before", "after"])(
    "a period with a default value keeps its figure, added %s",
    (when) => {
      const dataset = over(parameter("period", "date_range", LAST_WEEK));
      const empty = emptyPageDocument("P");
      const document =
        when === "before"
          ? figure(dataset, range(dataset, empty))
          : range(dataset, figure(dataset, empty));
      expectValid(document);
      const variable = writtenBy(document, "control_date_range");
      expect(boundTo(document, "kpi_card", "period")).toBe(variable);
      expect(variablesOf(document)[variable]?.default).toEqual(LAST_WEEK);
      // Unticking gives the dataset its own default back.
      const back = connect(document, "control_date_range", "kpi_card", false, {
        datasets: [dataset],
        models: [],
      });
      expect(boundTo(back ?? {}, "kpi_card", "period")).toBeUndefined();
    },
  );

  it.each(["zone", "region"])("a required text parameter called %s, in either order", (name) => {
    const dataset = over(parameter(name, "text"));
    const empty = emptyPageDocument("P");
    const before = figure(dataset, chooser(dataset, empty), { [name]: "North" });
    const after = chooser(dataset, figure(dataset, empty, { [name]: "North" }));
    for (const document of [before, after]) {
      expectValid(document);
      const variable = boundTo(document, "kpi_card", name) ?? "";
      const written = widgets(document)
        .find((w) => w.id === "control_select")
        ?.interactions?.map((one) => one.variable);
      expect(written).toEqual([variable]);
      expect(rulesOf(document, "kpi_card")).toEqual([]);
    }
  });

  it("does not give a parameter to the control of another column", () => {
    const dataset = over(parameter("zone", "text"));
    const figured = figure(dataset, emptyPageDocument("P"), { zone: "North" });
    const document = addOver(dataset, figured, "control-select", {
      dataset,
      fields: { value: [by("shop")] },
    });
    expectValid(document);
    expect(boundTo(document, "kpi_card", "zone")).toBe("zone");
    expect(rulesOf(document, "kpi_card")).toEqual([rule("shop", "control_select")]);
  });
});

describe("the other controls of the gallery (issue 84)", () => {
  it("a select inside a filter bar filters, and the active filters return it", () => {
    let document = add(emptyPageDocument("P"), "filter-bar");
    document = select(add(card(document), "control-active-filters"));
    expectValid(document);
    expect(rulesOf(document, "kpi_card")).toEqual([rule("zone", "control_select")]);
    const active = widgets(document).find((w) => w.type === "control-active-filters");
    expect(active?.interactions).toEqual([
      { on: "clear", action: "clear_variables", variables: ["control_select"] },
    ]);
  });

  it.each(["before", "after"])("two selects and a date range together, added %s", (when) => {
    const controls = (document: DocumentObject) => dates(select(select(document), "shop"));
    const empty = emptyPageDocument("P");
    const document = when === "before" ? card(controls(empty)) : controls(card(empty));
    expectValid(document);
    expect(rulesOf(document, "kpi_card")).toEqual([
      rule("zone", "control_select"),
      rule("shop", "control_select_2"),
      rule("day", "control_date_range", "between"),
    ]);
  });
});

describe("a dataset with two periods", () => {
  it("fills the one that says it cuts the filtered column", () => {
    const dataset: EditorDataset = {
      ...SALES,
      parameters: [
        parameter("sold", "date_range", LAST_WEEK),
        { ...parameter("valid", "date_range", LAST_WEEK), column: "day" },
      ],
    };
    const document = addOver(
      dataset,
      addOver(dataset, emptyPageDocument("P"), "kpi-card", {
        dataset,
        fields: { value: [sum("amount")] },
      }),
      "control-date-range",
      { filters: { dataset, column: "day" } },
    );
    expectValid(document);
    expect(boundTo(document, "kpi_card", "valid")).toBe(writtenBy(document, "control_date_range"));
    expect(boundTo(document, "kpi_card", "sold")).toBeUndefined();
  });
});
