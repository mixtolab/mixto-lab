import { validatePage } from "@mixto/core";
import { validatePageWidgets } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { editorWidgetTypes } from "@/server/page-editor";
import { buildWidgetRegistry } from "@/server/widgets";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import {
  againstOf,
  comparedPeriod,
  lookBackOf,
  missingInModel,
  STARTING_SHIFT,
  setComparison,
  setLookBack,
  setSamePoint,
  setSetsAgainst,
  setSetsDuring,
  setSetsSamePoint,
  setsAgainstOf,
  setsDuringOf,
  setsStopAtSamePoint,
  settleSets,
  setWithin,
  stopsAtSamePoint,
  turnComparisonOn,
  withinOf,
} from "./compare-widget";
import { emptyPageDocument } from "./document";
import { setModelField } from "./edit-widget";
import { connect, filterControls, filterTargets, reads } from "./filters";
import { addWidget, type WidgetChoice } from "./insert-widget";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorParameter,
} from "./model";
import { initialModelChoice, modelFieldsFor, withField } from "./model-widget";
import { changeType, type Datum, startWith } from "./place-field";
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

describe("comparing a widget over a model (ADR 0431)", () => {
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
    // Like any other that is compared: half a month is not looked at against a whole one.
    expect(asked(document).compare).toEqual({
      against: { kind: "previous_period" },
      until: "same_point",
    });
    const [plain] = TYPES.filter((one) => one.data?.model === true && one.data.compare === false);
    const slot = plain?.data?.slots.find((one) => one.roles.includes("measure"));
    if (!slot) throw new Error("no type without a comparison");
    expect(modelFieldsFor(slot, MODEL).map((one) => one.name)).not.toContain("hours_change");
  });

  it("choosing another figure keeps what it was compared with and who it looks at", () => {
    let document = setComparison(overModel(), "bar_chart", null, { kind: "previous_year" });
    document = setWithin(document, "bar_chart", { kind: "value", name: "both" }, MODEL);
    const type = typeOf("bar-chart");
    const choice = initialModelChoice(type, MODEL);
    const { name } = measureSlot("bar-chart");
    document = setModelField(document, "bar_chart", type, choice, name, 0, "hours_change");
    expectValid(document);
    expect(asked(document).compare).toEqual({ against: { kind: "previous_year" } });
    expect(asked(document).sets).toEqual([{ kind: "value", value: "both" }]);
  });
});

describe("which set it looks at (ADR 0430)", () => {
  it("one of its model, one that a control says, or everything", () => {
    const one = setWithin(overModel(), "bar_chart", { kind: "value", name: "both" }, MODEL);
    expectValid(one);
    expect(withinOf(widgetIn(one, "bar_chart"))).toEqual({ kind: "value", name: "both" });
    const all = setWithin(one, "bar_chart", null, MODEL);
    expect(withinOf(widgetIn(all, "bar_chart"))).toBeNull();
    expect(asked(all)).not.toHaveProperty("sets");
    const sets = [1, 2].map((n) => ({ kind: "value", value: `s${n}` }));
    expect(withinOf({ modelData: { sets } })).toBe("other");
  });
});

describe("in which other period its sets are looked at (ADR 0467)", () => {
  const BOTH = { kind: "value", name: "both" } as const;
  const SAID = { kind: "variable", name: "control_comparison" };
  const ofPage = { against: SAID, until: "same_point" };
  const within = (document: DocumentObject) => setWithin(document, "bar_chart", BOTH, MODEL);

  it("one that is not compared takes the period the page speaks of, its control or the last one", () => {
    const controlled = within(add(overModel(), "control-comparison"));
    expectValid(controlled);
    expect(asked(controlled).setsPeriod).toEqual(ofPage);
    expect(asked(controlled)).not.toHaveProperty("compare");

    const beside = setComparison(
      overModel("kpi-card", "hours", overModel()),
      "kpi_card",
      null,
      STARTING_SHIFT,
    );
    // The other one takes the whole period: one day less, and they would be others.
    expect(asked(within(beside)).setsPeriod).toEqual({ against: STARTING_SHIFT });
    // Nobody is compared with anything: there is no other period to speak of.
    expect(asked(within(overModel()))).not.toHaveProperty("setsPeriod");
  });

  it("one that is compared says it only if it is with another", () => {
    const followed = within(
      setComparison(add(overModel(), "control-comparison"), "bar_chart", null, SAID as never),
    );
    expect(asked(followed)).not.toHaveProperty("setsPeriod");
    const own = within(
      setComparison(add(overModel(), "control-comparison"), "bar_chart", null, {
        kind: "previous_period",
      }),
    );
    expectValid(own);
    expect(asked(own).compare).toEqual({ against: { kind: "previous_period" } });
    expect(asked(own).setsPeriod).toEqual(ofPage);
  });

  it("on stopping to compare, they are still those of the page; without sets, nothing is left", () => {
    const followed = within(
      setComparison(add(overModel(), "control-comparison"), "bar_chart", null, SAID as never),
    );
    const stopped = settleSets(
      setComparison(followed, "bar_chart", null, null),
      "bar_chart",
      MODEL,
    );
    expectValid(stopped);
    expect(asked(stopped).setsPeriod).toEqual(ofPage);
    expect(asked(setWithin(stopped, "bar_chart", null, MODEL))).not.toHaveProperty("setsPeriod");
  });

  it("it is chosen by hand, and what was chosen stays", () => {
    const document = within(add(overModel(), "control-comparison"));
    const year = setSetsAgainst(document, "bar_chart", { kind: "previous_year" });
    expectValid(year);
    expect(setsAgainstOf(widgetIn(year, "bar_chart"))).toEqual({ kind: "previous_year" });
    expect(setsStopAtSamePoint(widgetIn(year, "bar_chart"))).toBe(true);
    const whole = setSetsSamePoint(year, "bar_chart", false);
    expect(asked(whole).setsPeriod).toEqual({ against: { kind: "previous_year" } });
    expect(settleSets(whole, "bar_chart", MODEL)).toBe(whole);
  });

  it("whichever of the two controls arrives first, the widget ends with both", () => {
    const orders = [
      ["control-comparison", "control-segmented"],
      ["control-segmented", "control-comparison"],
    ] as const;
    for (const order of orders) {
      let document = overModel();
      for (const type of order) {
        document = add(document, type, type === "control-segmented" ? { sets: MODEL } : {});
      }
      expectValid(document);
      expect(asked(document).sets).toEqual([{ kind: "variable", name: "control_segmented" }]);
      expect(asked(document).setsPeriod).toEqual(ofPage);
      // And so does what is added later.
      const later = overModel("kpi-card", "hours", document);
      expect(asked(later, "kpi_card").setsPeriod).toEqual(ofPage);
      const off = connect(document, "control_comparison", "bar_chart", false, CATALOG);
      expect(off && asked(off).setsPeriod).not.toEqual(ofPage);
      expect(off && reads(off.widgets, "control_comparison")).toBe(false);
    }
  });

  it("one that stops following the days of the page is still of those of the page", () => {
    const DAYS = { kind: "variable", name: "control_date_range" };
    const document = within(add(add(overModel(), "control-date-range"), "control-comparison"));
    expect(asked(document).setsPeriod).toEqual(ofPage);
    const reach = (one: DocumentObject) => {
      const [control] = filterControls(one).filter((each) => each.variable === DAYS.name);
      if (!control) throw new Error("no control of days");
      return filterTargets(one, control, CATALOG).find(({ id }) => id === "bar_chart");
    };
    expect(reach(document)).toMatchObject({ on: true });
    const history = connect(document, DAYS.name, "bar_chart", false, CATALOG) ?? {};
    expectValid(history);
    expect(asked(history)).not.toHaveProperty("filters");
    expect(asked(history).setsPeriod).toEqual({ during: DAYS, ...ofPage });
    // Saying whose days they are filters none of its figures: it can be connected again.
    expect(reach(history)).toMatchObject({ on: false, locked: false, match: true });
    const back = connect(history, DAYS.name, "bar_chart", true, CATALOG) ?? {};
    expectValid(back);
    expect(asked(back).setsPeriod).toEqual(ofPage);
  });

  it("one that never followed them says the days of the others as soon as it looks at a set", () => {
    let document = add(add(overModel(), "control-date-range"), "control-comparison");
    document = connect(document, "control_date_range", "bar_chart", false, CATALOG) ?? {};
    expect(asked(document)).not.toHaveProperty("setsPeriod");
    document = within(document);
    expectValid(document);
    expect(setsDuringOf(widgetIn(document, "bar_chart"))).toBe("control_date_range");
    // By hand, each half apart: taking one leaves the other.
    const own = setSetsDuring(document, "bar_chart", null);
    expect(asked(own).setsPeriod).toEqual(ofPage);
    const alone = setSetsAgainst(document, "bar_chart", null);
    expectValid(alone);
    expect(asked(alone).setsPeriod).toEqual({
      during: { kind: "variable", name: "control_date_range" },
    });
    expect(setsAgainstOf(widgetIn(alone, "bar_chart"))).toBeNull();
    expect(asked(setSetsDuring(alone, "bar_chart", null))).not.toHaveProperty("setsPeriod");
    const back = connect(alone, "control_comparison", "bar_chart", true, CATALOG) ?? {};
    expect(asked(back).setsPeriod).toEqual(asked(document).setsPeriod);
  });

  it("a measure that is only of a set counts as much as the set of the widget", () => {
    const model = {
      ...MODEL,
      fields: MODEL.fields.map((one) => (one.name === "hours" ? { ...one, within: true } : one)),
    } as EditorModel;
    const document = add(overModel(), "control-comparison");
    expect(asked(settleSets(document, "bar_chart", model)).setsPeriod).toEqual(ofPage);
    expect(settleSets(document, "bar_chart", MODEL)).toBe(document);
  });
});

describe("a control that says which set the page looks at (ADR 0432)", () => {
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
    const alone = setWithin(overModel(), "bar_chart", { kind: "value", name: "both" }, MODEL);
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

describe("a new widget that starts compared (ADR 0424)", () => {
  const dated = (column: string): EditorDataset => ({
    id: "0197a000-0000-7000-8000-0000000000d1",
    name: "Runs",
    columns: [
      { name: "day", type: "date", label: null },
      { name: "serviced", type: "date", label: null },
      { name: "hours", type: "decimal", label: null },
    ] as unknown as EditorDataset["columns"],
    parameters: [
      {
        name: "stretch",
        type: "date_range",
        itemType: null,
        needsValue: false,
        hasDefault: true,
        default: { kind: "fixed", from: "2026-01-01", to: "2026-01-31" },
        column,
        label: null,
        choices: [],
      } as EditorParameter,
    ],
  });
  const born = (
    type: string,
    source: EditorDataset | EditorModel,
    document: DocumentObject,
    column = "hours",
  ) => {
    const datum: Datum =
      "fields" in source
        ? { kind: "model", model: source, field: source.fields.find(isFigure) as EditorModelField }
        : {
            kind: "column",
            dataset: source,
            column: source.columns.find(
              ({ name }) => name === column,
            ) as EditorDataset["columns"][number],
          };
    const made = startWith(document, typeOf(type), datum, "A chart", TYPES, undefined);
    if (made === null) throw new Error(type);
    return { ...made, widget: widgetIn(made.document, made.id) };
  };
  const isFigure = (field: EditorModelField) => field.role === "measure";
  const page = () => emptyPageDocument("Machines");

  it("takes the year before, up to the same point, over a dataset and over a model", () => {
    for (const source of [dated("day"), MODEL]) {
      for (const type of ["line-chart", "kpi-row", "kpi-card"]) {
        const { widget, document } = born(type, source, page());
        expect([type, againstOf(widget)]).toEqual([type, { kind: "previous_year" }]);
        expect(stopsAtSamePoint(widget)).toBe(true);
        const checked = validatePageWidgets(document, registry);
        expect(checked.ok ? [] : checked.problems).toEqual([]);
      }
    }
  });

  it("is compared with what the page already is: its control, or the last one that compares", () => {
    const first = born("line-chart", MODEL, page());
    const shifted = setComparison(first.document, first.id, null, STARTING_SHIFT);
    expect(againstOf(born("kpi-row", MODEL, shifted).widget)).toEqual(STARTING_SHIFT);
    const controlled = {
      ...shifted,
      variables: { before: { type: "comparison", label: "Against", default: null } },
    } as DocumentObject;
    expect(againstOf(born("kpi-row", MODEL, controlled).widget)).toEqual({
      kind: "variable",
      name: "before",
    });
  });

  it("one that did not start that way is compared as the page is when it is turned on", () => {
    const { document, id } = born("table", MODEL, {
      ...page(),
      variables: { before: { type: "comparison", label: "Against", default: null } },
    } as DocumentObject);
    expect(againstOf(widgetIn(document, id))).toBeNull();
    const compared = widgetIn(turnComparisonOn(document, id, null), id);
    expect(againstOf(compared)).toEqual({ kind: "variable", name: "before" });
    expect(stopsAtSamePoint(compared)).toBe(true);
    const alone = born("table", MODEL, page());
    const first = widgetIn(turnComparisonOn(alone.document, alone.id, null), alone.id);
    expect(againstOf(first)).toEqual({ kind: "previous_year" });
  });

  it("is not when it would fail: no period, no date, or a date that is not of the period", () => {
    const { parameters: _none, ...alone } = dated("day");
    expect(againstOf(born("line-chart", { ...alone, parameters: [] }, page()).widget)).toBeNull();
    // The date that is proposed is that of the period; the one somebody brings may be another.
    expect(againstOf(born("line-chart", dated("serviced"), page()).widget)).not.toBeNull();
    expect(
      againstOf(born("line-chart", dated("serviced"), page(), "serviced").widget),
    ).not.toBeNull();
    expect(againstOf(born("line-chart", dated("serviced"), page(), "day").widget)).toBeNull();
    // A total goes by no date: there is nothing that could not be paired.
    expect(againstOf(born("kpi-row", dated("serviced"), page()).widget)).not.toBeNull();
    const dateless = { ...MODEL, fields: MODEL.fields.filter(({ name }) => name !== "date") };
    expect(againstOf(born("kpi-row", dateless, page()).widget)).toBeNull();
  });

  it("is not in the types that do not ask for it", () => {
    expect(againstOf(born("table", MODEL, page()).widget)).toBeNull();
  });
});

describe("looking before the period chosen (ADR 0457)", () => {
  /** A type that says what is out of the usual: it starts with a year of history. */
  const looking = (name: string) => {
    const type = typeOf(name);
    if (type.data === null) throw new Error(name);
    return { ...type, data: { ...type.data, before: 12 } };
  };
  const start = (type = looking("bar-chart"), model = MODEL) =>
    addWidget(
      emptyPageDocument("P"),
      type,
      {
        title: "",
        typeName: type.type,
        dataset: null,
        fields: {},
        model: initialModelChoice(type, model),
      },
      TYPES,
      { datasets: [], models: [model] },
    );

  it("a type that says so starts looking back, if its model has a date", () => {
    const document = start();
    expectValid(document);
    expect(lookBackOf(widgetIn(document, "bar_chart"))).toEqual({ amount: 12 });
    expect(lookBackOf(widgetIn(overModel(), "bar_chart"))).toBeNull();
    const undated = { ...MODEL, fields: MODEL.fields.filter((one) => one.name !== "date") };
    expect(lookBackOf(widgetIn(start(looking("bar-chart"), undated), "bar_chart"))).toBeNull();
  });

  it("how far is chosen, in the periods it shows or in others, and it can be turned off", () => {
    const far = setLookBack(start(), "bar_chart", { amount: 90, unit: "day" });
    expectValid(far);
    expect(asked(far).before).toEqual({ amount: 90, unit: "day" });
    const type = looking("bar-chart");
    const choice = initialModelChoice(type, MODEL);
    const { name } = measureSlot("bar-chart");
    const other = setModelField(far, "bar_chart", type, choice, name, 0, "hours_change");
    expect(asked(other).before).toEqual({ amount: 90, unit: "day" });
    const off = setLookBack(far, "bar_chart", null);
    expectValid(off);
    expect(asked(off)).not.toHaveProperty("before");
    // Another figure does not bring it back.
    const again = setModelField(off, "bar_chart", type, choice, name, 0, "hours");
    expect(asked(again)).not.toHaveProperty("before");
  });

  it("does not go together with comparing: the last one chosen stays", () => {
    const compared = setComparison(start(), "bar_chart", null, { kind: "previous_year" });
    expectValid(compared);
    expect(asked(compared)).not.toHaveProperty("before");
    const back = setLookBack(compared, "bar_chart", { amount: 6 });
    expectValid(back);
    expect(asked(back)).not.toHaveProperty("compare");
    const both = structuredClone(back);
    asked(both).compare = { against: { kind: "previous_year" } };
    const page = validatePage(both);
    expect(page.ok ? [] : page.problems.map((one) => one.reason)).toEqual(["before_and_compare"]);
  });

  it("goes and comes with the type it is drawn as", () => {
    const [from, to] = [looking("bar-chart"), typeOf("ranking-list")];
    const source = { kind: "model" as const, model: MODEL };
    const plain = changeType(start(), "bar_chart", from, to, source, "Ranking");
    expect(asked(plain ?? {})).not.toHaveProperty("before");
    const back = changeType(plain ?? {}, "bar_chart", to, from, source, "Bars");
    expect(asked(back ?? {}).before).toEqual({ amount: 12 });
  });
});
