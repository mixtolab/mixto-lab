import { validatePage } from "@mixto/core";
import { validatePageWidgets } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { editorWidgetTypes } from "@/server/page-editor";
import { buildWidgetRegistry } from "@/server/widgets";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import {
  againstOf,
  comparedPeriod,
  missingInModel,
  STARTING_SHIFT,
  setComparison,
  setSamePoint,
  setWithin,
  stopsAtSamePoint,
  withinOf,
} from "./compare-widget";
import { emptyPageDocument } from "./document";
import { setModelField } from "./edit-widget";
import { connect, filterControls, filterTargets } from "./filters";
import { addWidget, type WidgetChoice } from "./insert-widget";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorParameter,
} from "./model";
import { initialModelChoice, modelFieldsFor, withField } from "./model-widget";
import { widgetIn } from "./widget-options";

const registry = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
const TYPES = editorWidgetTypes(registry);
const typeOf = (name: string) => {
  const found = TYPES.find((one) => one.type === name);
  if (!found) throw new Error(name);
  return found;
};

// ── Another subject on purpose: machines that were running, not shops ──────────────────

const cut = (name: string, more: Partial<EditorModelField> = {}): EditorModelField =>
  ({
    name,
    label: name,
    role: "dimension",
    type: "text",
    levels: [],
    levelRequired: false,
    ...more,
  }) as EditorModelField;
const figure = (name: string, more: Partial<EditorModelField> = {}) =>
  cut(name, {
    role: "measure",
    type: "decimal",
    cuts: { machine: {}, date: {} },
    ...more,
  } as never);
const MODEL: EditorModel = {
  id: "0197a000-0000-7000-8000-00000000000a",
  name: "Plant",
  currencies: [],
  fields: [
    cut("machine"),
    cut("date", {
      type: "date",
      levelRequired: true,
      levels: [
        { name: "day", label: "day", type: "date" },
        { name: "month", label: "month", type: "date" },
      ],
    }),
    figure("hours"),
    figure("hours_change", { compares: true }),
  ],
  sets: [
    { name: "both", label: "Running in both", description: null },
    { name: "watched", label: "Watched", description: null },
  ],
};
const PERIOD: EditorParameter = {
  name: "period",
  label: null,
  type: "date_range",
  itemType: null,
  choices: [],
  needsValue: false,
  hasDefault: false,
  default: null,
} as unknown as EditorParameter;
const DATASET: EditorDataset = {
  id: "0197a000-0000-7000-8000-000000000001",
  name: "Hours",
  columns: [
    { name: "machine", type: "text", label: null },
    { name: "day", type: "date", label: null },
    { name: "hours", type: "decimal", label: null },
  ],
  parameters: [PERIOD],
};
const CATALOG = { datasets: [DATASET], models: [MODEL] };

const add = (document: DocumentObject, type: string, choice: Partial<WidgetChoice> = {}) =>
  addWidget(
    document,
    typeOf(type),
    { title: "", typeName: type, dataset: null, fields: {}, ...choice },
    TYPES,
    CATALOG,
  );
const measureSlot = (type: string) => {
  const slot = typeOf(type).data?.slots.find((one) => one.roles.includes("measure"));
  if (!slot) throw new Error(type);
  return slot;
};
const overModel = (type = "bar-chart", measure = "hours", document = emptyPageDocument("P")) => {
  const choice = initialModelChoice(typeOf(type), MODEL);
  const field = MODEL.fields.find((one) => one.name === measure);
  if (!field) throw new Error(measure);
  return add(document, type, {
    model: withField(measureSlot(type), choice, { model: MODEL, field }, 0),
  });
};
const asked = (document: DocumentObject, id = "bar_chart") =>
  widgetIn(document, id)?.modelData as Record<string, unknown>;

/** The server would save and publish it. */
function expectValid(document: DocumentObject) {
  const page = validatePage(document);
  expect(page.ok ? [] : page.problems).toEqual([]);
  const checked = validatePageWidgets(document, registry);
  expect(checked.ok ? [] : checked.problems).toEqual([]);
}

describe("comparing a widget over a model (ADR 0411)", () => {
  it("says what it lacks: a date in its model, or a filter that says which period", () => {
    const widget = widgetIn(overModel(), "bar_chart");
    expect(missingInModel(widget, MODEL)).toBe("filter");
    const undated = { ...MODEL, fields: MODEL.fields.filter((one) => one.name !== "date") };
    expect(missingInModel(widget, undated)).toBe("date");
    const filters = [{ field: "date", op: "not_null" }];
    expect(missingInModel({ modelData: { ...asked(overModel()), filters } }, MODEL)).toBeNull();
  });

  it("with a time before that whoever builds it writes, and stopping leaves it as it was", () => {
    const before = overModel();
    const on = setComparison(before, "bar_chart", null, STARTING_SHIFT);
    expectValid(on);
    expect(againstOf(widgetIn(on, "bar_chart"))).toEqual({
      kind: "shift",
      amount: 52,
      unit: "week",
    });
    const short = setSamePoint(on, "bar_chart", true);
    expectValid(short);
    expect(stopsAtSamePoint(widgetIn(short, "bar_chart"))).toBe(true);
    // Another period, and it still stops at the same point.
    const year = setComparison(short, "bar_chart", null, { kind: "previous_year" });
    expect(asked(year).compare).toEqual({
      against: { kind: "previous_year" },
      until: "same_point",
    });
    const off = setComparison(year, "bar_chart", null, null);
    expectValid(off);
    expect(asked(off)).toEqual(asked(before));
  });

  it("an order by what changed is one by the figure once it is not compared", () => {
    const on = setComparison(overModel(), "bar_chart", null, { kind: "previous_year" });
    Object.assign(asked(on), { sort: [{ field: "hours", direction: "desc", part: "change" }] });
    expectValid(on);
    const off = setComparison(on, "bar_chart", null, null);
    expectValid(off);
    expect(asked(off).sort).toEqual([{ field: "hours", direction: "desc" }]);
  });

  it("a figure that looks at the other period brings one, and only goes where it is drawn", () => {
    const document = overModel("bar-chart", "hours_change");
    expectValid(document);
    expect(asked(document).compare).toEqual({ against: { kind: "previous_period" } });
    const [plain] = TYPES.filter((one) => one.data?.model === true && one.data.compare === false);
    const slot = plain?.data?.slots.find((one) => one.roles.includes("measure"));
    if (!slot) throw new Error("no type without a comparison");
    expect(modelFieldsFor(slot, MODEL).map((one) => one.name)).not.toContain("hours_change");
  });

  it("choosing another figure keeps what it was compared with and who it looks at", () => {
    let document = setComparison(overModel(), "bar_chart", null, { kind: "previous_year" });
    document = setWithin(document, "bar_chart", { kind: "value", name: "both" });
    const type = typeOf("bar-chart");
    const choice = initialModelChoice(type, MODEL);
    const { name } = measureSlot("bar-chart");
    document = setModelField(document, "bar_chart", type, choice, name, 0, "hours_change");
    expectValid(document);
    expect(asked(document).compare).toEqual({ against: { kind: "previous_year" } });
    expect(asked(document).sets).toEqual([{ kind: "value", value: "both" }]);
  });
});

describe("which set it looks at (ADR 0410)", () => {
  it("one of its model, one that a control says, or everything", () => {
    const one = setWithin(overModel(), "bar_chart", { kind: "value", name: "both" });
    expectValid(one);
    expect(withinOf(widgetIn(one, "bar_chart"))).toEqual({ kind: "value", name: "both" });
    const all = setWithin(one, "bar_chart", null);
    expect(withinOf(widgetIn(all, "bar_chart"))).toBeNull();
    expect(asked(all)).not.toHaveProperty("sets");
    const sets = [1, 2].map((n) => ({ kind: "value", value: `s${n}` }));
    expect(withinOf({ modelData: { sets } })).toBe("other");
  });
});

describe("a control that says which set the page looks at (ADR 0412)", () => {
  const SETS = [
    { value: "both", label: "Running in both" },
    { value: "watched", label: "Watched" },
  ];

  it.each(["control-segmented", "control-select"])("%s offers them and connects", (type) => {
    const id = type.replace("-", "_");
    const document = add(overModel(), type, { title: "Machines", sets: MODEL });
    expectValid(document);
    // Nothing is chosen: adding it changes no figure.
    expect((document.variables as Record<string, unknown>)[id]).toEqual({
      type: "choice",
      label: "Machines",
      choices: SETS,
      default: null,
    });
    expect(widgetIn(document, id)).not.toHaveProperty("data");
    expect(asked(document).sets).toEqual([{ kind: "variable", name: id }]);
    // And so does what is added later.
    const later = overModel("kpi-card", "hours", document);
    expectValid(later);
    expect(asked(later, "kpi_card").sets).toEqual([{ kind: "variable", name: id }]);
  });

  it("takes the place of what the widget said by itself, and leaving it takes nothing else", () => {
    const alone = setWithin(overModel(), "bar_chart", { kind: "value", name: "both" });
    const document = add(alone, "control-segmented", { sets: MODEL });
    expect(asked(document).sets).toEqual([{ kind: "variable", name: "control_segmented" }]);
    const off = connect(document, "control_segmented", "bar_chart", false, CATALOG);
    expect(off && asked(off)).not.toHaveProperty("sets");
  });

  it("only reaches widgets whose model has everything it offers", () => {
    const document = add(overModel(), "control-segmented", { sets: MODEL });
    const [control] = filterControls(document);
    if (!control) throw new Error("no control");
    expect(control.kind).toBe("set");
    const other = { ...MODEL, sets: MODEL.sets?.slice(0, 1) };
    expect(
      filterTargets(document, control, { ...CATALOG, models: [other as EditorModel] }),
    ).toEqual([]);
    expect(filterTargets(document, control, CATALOG).map((one) => one.id)).toEqual(["bar_chart"]);
  });
});

describe("the comparison control reaches the widgets over a model", () => {
  it("takes the ones that compare, and gives them back what they had", () => {
    const year = setComparison(overModel(), "bar_chart", null, { kind: "previous_year" });
    const document = add(year, "control-comparison");
    expectValid(document);
    expect(asked(document).compare).toEqual({
      against: { kind: "variable", name: "control_comparison" },
    });
    // It starts where the page was: adding it changes no figure.
    expect(document.variables).toMatchObject({
      control_comparison: { default: { kind: "previous_year" } },
    });
    const off = connect(document, "control_comparison", "bar_chart", false, CATALOG);
    expect(off && asked(off).compare).toEqual({ against: { kind: "previous_year" } });
  });

  it("does not reach one that is not compared", () => {
    const document = add(overModel(), "control-comparison");
    expect(asked(document)).not.toHaveProperty("compare");
  });
});

describe("comparing a widget over a dataset", () => {
  const bars = () =>
    add(emptyPageDocument("P"), "bar-chart", {
      dataset: DATASET,
      fields: {
        axis: [{ column: "machine", agg: null }],
        values: [{ column: "hours", agg: "sum" }],
      },
    });
  const dataOf = (document: DocumentObject) =>
    widgetIn(document, "bar_chart")?.data as Record<string, unknown>;

  it("takes a period of the page, and stopping leaves the figures as they were", () => {
    const before = bars();
    const type = typeOf("bar-chart");
    expect(comparedPeriod(type, widgetIn(before, "bar_chart"), DATASET)).toBe("period");
    expect(againstOf(widgetIn(before, "bar_chart"))).toBeNull();
    const next = setComparison(before, "bar_chart", DATASET, { kind: "previous_year" }, "period");
    expectValid(next);
    expect(dataOf(next).compare).toEqual({ against: { kind: "previous_year" } });
    expect(dataOf(next).params).toEqual({ period: { kind: "variable", name: "period" } });
    expect(next.variables).toMatchObject({ period: { type: "date_range" } });
    const off = setComparison(next, "bar_chart", DATASET, null, "period");
    expect(dataOf(off)).not.toHaveProperty("compare");
  });

  it("with two periods says which, and does not touch a value that is already given", () => {
    const dataset = { ...DATASET, parameters: [PERIOD, { ...PERIOD, name: "other" }] };
    const document = bars();
    const given = { other: { kind: "value", value: null } };
    dataOf(document).params = given;
    const next = setComparison(
      document,
      "bar_chart",
      dataset,
      { kind: "previous_period" },
      "other",
    );
    expect(dataOf(next).compare).toEqual({
      against: { kind: "previous_period" },
      rangeParam: "other",
    });
    expect(dataOf(next).params).toEqual(given);
    expect(comparedPeriod(typeOf("bar-chart"), widgetIn(next, "bar_chart"), dataset)).toBe("other");
  });

  it("is not offered without a period, without figures or if the type does not show it", () => {
    const type = typeOf("bar-chart");
    const widget = widgetIn(bars(), "bar_chart");
    expect(comparedPeriod(type, widget, { ...DATASET, parameters: [] })).toBeNull();
    expect(comparedPeriod(type, { ...widget, data: { shape: {} } }, DATASET)).toBeNull();
    const plain = { ...type, data: type.data && { ...type.data, compare: false } };
    expect(comparedPeriod(plain, widget, DATASET)).toBeNull();
    expect(againstOf({ data: { compare: { against: { kind: "rule", name: "r" } } } })).toBe(
      "other",
    );
  });
});
