import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MAX_DOCUMENT_PROBLEMS } from "./documents-problems";
import {
  codeKindOf,
  filterOperand,
  optionProblems,
  PAGE_MAX_BYTES,
  PAGE_MAX_DEPTH,
  PAGE_MAX_MEASURES,
  PAGE_OPTION_LIST_MAX,
  PAGE_OPTION_TEXT_MAX,
  PAGE_OPTIONS_MAX_DEPTH,
  PAGE_PROBLEM_REASONS,
  type PageProblem,
  pageWidgetSchema,
  questionColumns,
  scanForCode,
  validatePage,
} from "./page-document";
import { widgetDataVariables } from "./page-variables";

type Json = Record<string, unknown>;

const fixture = (name: string): Json =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL(`../fixtures/page/${name}.json`, import.meta.url)), "utf8"),
  );

/** A widget linked to a model's measures, with its declared alias. */
function withModel(d: Json, change: (data: Json) => void = () => {}): void {
  const modelData: Json = {
    model: "ventas",
    measures: ["venta", "unidades"],
    by: [{ dimension: "region" }],
    filters: [{ field: "region", op: "ne", value: { kind: "value", value: "Sur" } }],
    sort: [{ field: "venta", direction: "desc" }],
    slots: { columns: ["region", "venta", "unidades"] },
  };
  change(modelData);
  d.schemaVersion = 2;
  d.models = { ventas: { id: otherPage } };
  const w = widget(d, 1);
  delete w.data;
  delete w.interactions;
  w.options = {};
  w.modelData = modelData;
}

/** A copy of the five-widget example, changed by `change`. */
function page(change: (doc: Json) => void = () => {}): Json {
  const doc = structuredClone(fixture("v1-five-widgets"));
  change(doc);
  return doc;
}

// Typed accessors to the copy, without `any` or `!`.
function obj(value: unknown): Json {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return value as Json;
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("expected a list");
  return value;
}
const widget = (doc: Json, i: number) => obj(list(doc.widgets)[i]);
const data = (doc: Json, i: number) => obj(widget(doc, i).data);
const shape = (doc: Json, i: number) => obj(data(doc, i).shape);
const box = (doc: Json, i: number, bp: string) => obj(obj(widget(doc, i).layout)[bp]);

function problems(raw: unknown): readonly PageProblem[] {
  const result = validatePage(raw);
  if (result.ok) throw new Error("expected the document to be rejected");
  return result.problems;
}

const pathAndReason = (raw: unknown) => problems(raw).map((p) => [p.path, p.reason]);

/** `levels` nested objects, one inside another, with a text at the bottom. */
function nest(levels: number): unknown {
  let node: unknown = "fin";
  for (let i = 0; i < levels; i += 1) node = { a: node };
  return node;
}

/** A field variable (the metric selector) between two measures of the table by store. */
function withMetric(d: Json): void {
  obj(d.variables).metrica = {
    type: "field",
    label: "Métrica",
    choices: [{ field: "venta_neta", label: "Venta neta" }, { field: "unidades" }],
    default: "venta_neta",
  };
  shape(d, 1).measures = [
    { name: "venta_neta", agg: "sum", field: "venta_neta" },
    { name: "unidades", agg: "sum", field: "unidades" },
  ];
}
const metric = { kind: "variable", name: "metrica" };

// Formulas (ADR 0274).
const call = (fn: string, ...args: unknown[]) => ({ kind: "call", fn, args });
const column = (name: string) => ({ kind: "column", name });
const field = (name: string) => ({ kind: "measure", name });
/** The example is from version 1, and formulas are from 3. */
function toCurrent(d: Json): void {
  d.schemaVersion = 4;
  d.models = {};
}
/** The table by store with a formula calculated field. */
const withFormula =
  (formula: unknown, more: Json = {}) =>
  (d: Json) => {
    toCurrent(d);
    shape(d, 1).calculated = [{ name: "cuenta", op: "formula", formula, ...more }];
  };
/** A sum of `parts` parts: it nests two JSON levels for each one. */
function longSum(parts: number): unknown {
  let sum: unknown = call("sum", column("venta"));
  for (let i = 1; i < parts; i += 1)
    sum = call("add", sum, { kind: "value", type: "integer", value: "1" });
  return sum;
}
const FORMULA_AT = "/widgets/1/data/shape/calculated/0/formula";
const otherPage = "0195f3a0-7c1e-7a12-a4e5-f60718293a4b";

describe("filterOperand: whether a filter of a page applies, and against what", () => {
  const written = (value: unknown) => filterOperand({ kind: "value", value }, {});
  const chosen = (variables: Record<string, unknown>) =>
    filterOperand({ kind: "variable", name: "zone" }, variables);

  it("compares a written value as it is, the empty text, zero and false too", () => {
    for (const value of ["", 0, false, [""], ["", ""]]) expect(written(value)).toEqual({ value });
  });

  it("leaves the filter out only for a variable with nothing chosen", () => {
    for (const variables of [{}, { zone: null }, { zone: "" }, { zone: [] }]) {
      expect(chosen(variables)).toBeNull();
    }
    for (const value of ["north", 0, false, [""]]) {
      expect(chosen({ zone: value })).toEqual({ value });
    }
  });
});

describe("documentos válidos", () => {
  // The version 1 pages already saved: they are valid, and converted they are equal to their 4
  // example.
  it.each(["v1-five-widgets", "v1-all-parts", "v1-empty"])("%s valida", (name) => {
    const result = validatePage(fixture(name));
    expect(result.ok && result.upgradedFrom).toBe(1);
    // The page already read does not carry the version: it is compared with its example without it.
    const { schemaVersion, ...converted } = fixture(name.replace("v1", "v4"));
    expect(schemaVersion).toBe(4);
    expect(result.ok && result.page).toEqual({ ...converted, measures: {} });
  });

  // What was saved in 2 does not change at all: only the number goes up.
  it.each(["v2-five-widgets", "v2-all-parts", "v2-empty", "v2-model-metrics"])(
    "%s valida y queda igual",
    (name) => {
      const result = validatePage(fixture(name));
      expect(result.ok && result.upgradedFrom).toBe(2);
      const { schemaVersion, ...same } = fixture(name);
      expect(schemaVersion).toBe(2);
      expect(result.ok && result.page).toEqual({ ...same, measures: {} });
    },
  );

  // And neither does what was saved in 3: it keeps comparing against the whole period.
  it.each(["v3-five-widgets", "v3-all-parts", "v3-empty", "v3-formulas"])("%s valida", (name) => {
    const result = validatePage(fixture(name));
    expect(result.ok && result.upgradedFrom).toBe(3);
    const { schemaVersion, ...same } = fixture(name);
    expect(schemaVersion).toBe(3);
    expect(result.ok && result.page).toEqual({ ...same, measures: {} });
  });

  // Nor what was saved in 4: it keeps grouping by whole columns.
  it.each(["v4-five-widgets", "v4-all-parts", "v4-empty", "v4-formulas", "v4-same-point"])(
    "%s valida",
    (name) => {
      const result = validatePage(fixture(name));
      expect(result.ok && result.upgradedFrom).toBe(4);
      const { schemaVersion, ...same } = fixture(name);
      expect(schemaVersion).toBe(4);
      expect(result.ok && result.page).toEqual({ ...same, measures: {} });
    },
  );

  // Nor what was saved in 5: it keeps grouping by whole columns.
  it.each(["v5-five-widgets", "v5-all-parts", "v5-empty", "v5-formulas", "v5-same-point"])(
    "%s valida",
    (name) => {
      const result = validatePage(fixture(name));
      expect(result.ok && result.upgradedFrom).toBe(5);
      const { schemaVersion, ...same } = fixture(name);
      expect(schemaVersion).toBe(5);
      expect(result.ok && result.page).toEqual({ ...same, measures: {} });
    },
  );

  // Nor what was saved in 6: no control says what it filters and no rule appears.
  it.each([
    "v6-five-widgets",
    "v6-all-parts",
    "v6-empty",
    "v6-formulas",
    "v6-same-point",
    "v6-date-level",
  ])("%s valida", (name) => {
    const result = validatePage(fixture(name));
    expect(result.ok && result.upgradedFrom).toBe(6);
    const { schemaVersion, ...same } = fixture(name);
    expect(schemaVersion).toBe(6);
    expect(result.ok && result.page).toEqual({ ...same, measures: {} });
  });

  it.each([
    "v7-five-widgets",
    "v7-all-parts",
    "v7-empty",
    "v7-formulas",
    "v7-same-point",
    "v7-date-level",
  ])("%s valida", (name) => {
    const result = validatePage(fixture(name));
    expect(result.ok && result.upgradedFrom).toBe(7);
    const { schemaVersion, ...same } = fixture(name);
    expect(schemaVersion).toBe(7);
    expect(result.ok && result.page).toEqual({ ...same, measures: {} });
  });

  it.each([
    "v8-five-widgets",
    "v8-all-parts",
    "v8-empty",
    "v8-formulas",
    "v8-same-point",
    "v8-date-level",
    "v8-model-metrics",
    "v8-own-columns",
    "v8-page-measures",
  ])("%s valida", (name) => {
    const result = validatePage(fixture(name));
    expect(result.ok && result.upgradedFrom).toBe(8);
    const { schemaVersion, ...same } = fixture(name);
    expect(schemaVersion).toBe(8);
    expect(result.ok && result.page).toEqual(same);
  });

  it.each([
    "v9-five-widgets",
    "v9-all-parts",
    "v9-empty",
    "v9-formulas",
    "v9-same-point",
    "v9-date-level",
    "v9-model-metrics",
    "v9-own-columns",
    "v9-page-measures",
    "v9-model-compared",
  ])("%s valida", (name) => {
    const result = validatePage(fixture(name));
    expect(result.ok && result.upgradedFrom).toBe(null);
  });

  it("un control dice qué columna filtra, desde la versión 7 y de un dataset de la página", () => {
    const saying = (dataset: string, version = 7) =>
      page((d) => {
        toCurrent(d);
        d.schemaVersion = version;
        widget(d, 0).filtersBy = { dataset, column: "zona" };
      });
    const [alias = ""] = Object.keys(obj(page(() => {}).datasets));
    expect(validatePage(saying(alias)).ok).toBe(true);
    expect(pathAndReason(saying(alias, 6))).toEqual([["/widgets/0/filtersBy", "unknown_key"]]);
    expect(pathAndReason(saying("otro"))).toEqual([
      ["/widgets/0/filtersBy/dataset", "unknown_dataset"],
    ]);
  });

  it("un widget enlazado a un modelo valida", () => {
    expect(validatePage(page((d) => withModel(d))).ok).toBe(true);
  });
});

describe("a widget over a model is compared and looks at its sets (ADR 0430 and 0431)", () => {
  const comparing = (change: (data: Json, doc: Json) => void = () => {}) => {
    const doc = structuredClone(fixture("v9-model-compared"));
    change(obj(widget(doc, 0).modelData), doc);
    return doc;
  };
  const at = "/widgets/0/modelData";

  it("before version 9 a page cannot ask for it", () => {
    const doc = comparing();
    doc.schemaVersion = 8;
    expect(pathAndReason(doc)).toEqual(
      expect.arrayContaining([
        [`${at}/compare`, "unknown_key"],
        [`${at}/sets`, "unknown_key"],
        ["/variables/universo/choices", "unknown_key"],
      ]),
    );
  });

  it("against another measure it asks for", () => {
    const doc = comparing((data) => {
      data.compare = { against: { kind: "measure", field: "unidades" } };
      data.sort = [{ field: "venta", direction: "desc" }];
    });
    expect(validatePage(doc).ok).toBe(true);
  });

  it.each<[string, (data: Json, doc: Json) => void, [string, string][]]>([
    [
      "a comparison variable nobody declared",
      (data) => {
        data.compare = { against: { kind: "variable", name: "otra" } };
      },
      [[`${at}/compare/against/name`, "unknown_variable"]],
    ],
    [
      "a comparison variable of another type",
      (data) => {
        data.compare = { against: { kind: "variable", name: "universo" } };
      },
      [[`${at}/compare/against/name`, "wrong_variable_type"]],
    ],
    [
      "sets looked at in the period of a variable of another type (ADR 0467)",
      (data) => {
        data.setsPeriod = { against: { kind: "variable", name: "universo" } };
      },
      [[`${at}/setsPeriod/against/name`, "wrong_variable_type"]],
    ],
    [
      "sets looked at in the days of a variable that says none (ADR 0467)",
      (data) => {
        data.setsPeriod = { during: { kind: "variable", name: "universo" } };
      },
      [[`${at}/setsPeriod/during/name`, "wrong_variable_type"]],
    ],
    [
      "sets looked at against a measure, which is not a period",
      (data) => {
        data.setsPeriod = { against: { kind: "measure", field: "unidades" } };
      },
      [[`${at}/setsPeriod/against/kind`, "not_allowed"]],
    ],
    [
      "a measure the widget does not ask for, or a cut, to compare with",
      (data) => {
        data.compare = { against: { kind: "measure", field: "region" } };
        delete data.sort;
      },
      [[`${at}/compare/against/field`, "unknown_field"]],
    ],
    [
      "to look back and also compare with another period (ADR 0457)",
      (data) => {
        data.before = { amount: 12 };
      },
      [[`${at}/before`, "before_and_compare"]],
    ],
    [
      "to order by what changed without another period",
      (data) => {
        delete data.compare;
      },
      [[`${at}/sort/0/part`, "formula_not_in_widget"]],
    ],
    [
      "a set that says it is chosen with a text",
      (data, doc) => {
        obj(doc.variables).libre = { type: "text", default: null };
        data.sets = [{ kind: "variable", name: "libre" }];
      },
      [[`${at}/sets/0/name`, "wrong_variable_type"]],
    ],
    [
      "the same set twice",
      (data) => {
        const one = { kind: "value", value: "con_meta" };
        data.sets = [one, one];
      },
      [[`${at}/sets/1`, "duplicate_name"]],
    ],
    [
      "a choice that starts with what it does not offer",
      (_data, doc) => {
        obj(obj(doc.variables).universo).default = "otra";
      },
      [["/variables/universo/default", "not_allowed"]],
    ],
    [
      "a choice that offers the same twice",
      (_data, doc) => {
        const choices = [{ value: "comparables" }, { value: "comparables", label: "Otra vez" }];
        obj(obj(doc.variables).universo).choices = choices;
      },
      [["/variables/universo/choices/1/value", "duplicate_name"]],
    ],
  ])("refuses %s", (_name, change, expected) => {
    expect(pathAndReason(comparing(change))).toEqual(expected);
  });
});

describe("a variable says which measure of a model is shown (ADR 0438)", () => {
  const choosing = (change: (data: Json, doc: Json) => void = () => {}) => {
    const doc = structuredClone(fixture("v9-model-chosen-measure"));
    change(obj(widget(doc, 0).modelData), doc);
    return doc;
  };
  const at = "/widgets/0/modelData";

  it("in a slot and in the order, and its data depend on it", () => {
    const result = validatePage(choosing());
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    const [first] = result.page.widgets;
    if (!first) throw new Error("The example has no widgets");
    expect(widgetDataVariables(first)).toEqual(["cifra", "contra", "universo"]);
  });

  it("before version 9 a page cannot ask for it", () => {
    const doc = choosing((data) => {
      delete data.compare;
      delete data.sets;
      delete data.sort;
    });
    doc.schemaVersion = 8;
    expect(pathAndReason(doc).map(([path]) => path)).toContain(`${at}/slots/columns/1`);
  });

  it.each<[string, (data: Json, doc: Json) => void, [string, string][]]>([
    [
      "one that can choose what the widget does not ask for",
      (data) => {
        data.measures = ["venta"];
      },
      [
        [`${at}/sort/0/field`, "unknown_field"],
        [`${at}/slots/columns/1`, "unknown_field"],
      ],
    ],
    [
      "one nobody declared, or of another type",
      (data) => {
        data.slots = { columns: ["region", { kind: "variable", name: "otra" }] };
        data.sort = [{ field: { kind: "variable", name: "universo" }, direction: "desc" }];
      },
      [
        [`${at}/sort/0/field/name`, "wrong_variable_type"],
        [`${at}/slots/columns/1/name`, "unknown_variable"],
      ],
    ],
  ])("refuses %s", (_name, change, expected) => {
    expect(pathAndReason(choosing(change))).toEqual(expected);
  });
});

describe("a widget over a model brings its own columns (ADR 0368)", () => {
  const bringing = (change: (data: Json) => void = () => {}) => {
    const doc = structuredClone(fixture("v8-own-columns"));
    change(obj(widget(doc, 0).modelData));
    return doc;
  };

  it("before version 8 a page cannot have them", () => {
    const doc = bringing();
    doc.schemaVersion = 7;
    expect(pathAndReason(doc).map(([path]) => path)).toContain("/widgets/0/modelData/columns");
  });

  it.each<[string, (data: Json) => void, [string, string][]]>([
    [
      "a name that starts with `_` and nobody brought",
      (data) => {
        const { _altura_max: _gone, ...rest } = obj(data.columns);
        data.columns = rest;
      },
      [["/widgets/0/modelData/measures/1", "unknown_field"]],
    ],
    [
      "a figure used to separate",
      (data) => {
        data.by = [{ dimension: "_altura_max" }];
        data.measures = ["venta"];
        data.slots = { columns: ["venta"] };
        delete data.sort;
      },
      [["/widgets/0/modelData/by/0/dimension", "unknown_field"]],
    ],
    [
      "a filter by a column nobody brought",
      (data) => {
        data.filters = [{ field: "_otra", op: "not_null" }];
      },
      [["/widgets/0/modelData/filters/0/field", "unknown_field"]],
    ],
  ])("refuses %s", (_name, change, expected) => {
    expect(pathAndReason(bringing(change))).toEqual(expected);
  });
});

describe("a page has measures of its own (ADR 0390)", () => {
  const measured = (change: (doc: Json) => void = () => {}) => {
    const doc = structuredClone(fixture("v8-page-measures"));
    change(doc);
    return doc;
  };
  const measureIn = (doc: Json, name: string) => obj(obj(doc.measures)[name]);
  const uses = (name: string): Json => ({ kind: "measure", name });
  const call = (fn: string, ...args: Json[]): Json => ({ kind: "call", fn, args });
  const nested = (levels: number): Json =>
    levels === 0 ? uses("lluvia") : call("not", nested(levels - 1));

  it("before version 8 a page has none, and one saved before is left without any", () => {
    const doc = measured();
    doc.schemaVersion = 7;
    expect(pathAndReason(doc)).toContainEqual(["/measures", "unknown_key"]);
    const before = validatePage(fixture("v7-model-metrics"));
    expect(before.ok && before.page.measures).toEqual({});
  });

  it("what the question of a widget brings: its columns, and the measures it uses with theirs", () => {
    const checked = validatePage(measured());
    if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
    const { page } = checked;
    const brought = page.widgets.map(
      (one) => one.modelData && questionColumns(page, one.modelData),
    );
    // The first one names a single measure, which uses another of the page.
    expect(Object.keys(brought[0] ?? {}).sort()).toEqual(["_agua_por_estacion", "_estaciones"]);
    const { model: _model, ...said } = page.measures._estaciones ?? {};
    expect(brought[0]?._estaciones).toEqual({ kind: "formula", ...said });
    expect(Object.keys(brought[1] ?? {}).sort()).toEqual(["_altura", "_zona"]);
    // And one that brings nothing says so: its question is the same as always.
    const [first] = page.widgets;
    if (!first?.modelData) throw new Error("The example has no widget over a model");
    expect(questionColumns(page, { ...first.modelData, measures: ["lluvia"] })).toBeUndefined();
  });

  it.each<[string, (doc: Json) => void, [string, string][]]>([
    [
      "one over a model the page does not name",
      (doc) => {
        measureIn(doc, "_altura").model = "otro";
      },
      [
        ["/measures/_altura/model", "unknown_model"],
        ["/widgets/1/modelData/measures/0", "unknown_field"],
      ],
    ],
    [
      "one that uses another the page does not have",
      (doc) => {
        measureIn(doc, "_altura").formula = call("round", uses("_nadie"));
      },
      [["/measures/_altura/formula/args/0", "unknown_field"]],
    ],
    [
      "one that uses itself through another",
      (doc) => {
        measureIn(doc, "_estaciones").formula = call("round", uses("_agua_por_estacion"));
      },
      [
        ["/measures/_agua_por_estacion/formula/args/1", "formula_cycle"],
        ["/measures/_estaciones/formula/args/0", "formula_cycle"],
      ],
    ],
    [
      "one that follows what is chosen on the page",
      (doc) => {
        measureIn(doc, "_altura").formula = { kind: "variable", name: "region" };
      },
      [["/measures/_altura/formula", "formula_not_in_widget"]],
    ],
    [
      "one that looks at another period",
      (doc) => {
        measureIn(doc, "_altura").formula = call("compared", uses("lluvia"));
      },
      [["/measures/_altura/formula", "formula_not_in_widget"]],
    ],
    [
      "one called like a column of the widget",
      (doc) => {
        const data = obj(widget(doc, 1).modelData);
        obj(data.columns)._altura = obj(data.columns)._zona;
      },
      [["/widgets/1/modelData/columns/_altura", "duplicate_name"]],
    ],
    [
      "one used to separate",
      (doc) => {
        obj(widget(doc, 1).modelData).by = [{ dimension: "_altura" }];
        obj(widget(doc, 1).modelData).measures = ["lluvia"];
        obj(widget(doc, 1).modelData).slots = { columns: ["lluvia"] };
      },
      [["/widgets/1/modelData/by/0/dimension", "unknown_field"]],
    ],
    [
      "a name a model could have",
      (doc) => {
        obj(doc.measures).altura = measureIn(doc, "_altura");
      },
      [["/measures/altura", "bad_name"]],
    ],
    [
      "a name that takes more than one line",
      (doc) => {
        measureIn(doc, "_altura").label = "Altura\nmedia";
      },
      [["/measures/_altura/label", "control_character"]],
    ],
    [
      "a formula over the caps, said once",
      (doc) => {
        measureIn(doc, "_altura").formula = nested(250);
      },
      [["/measures/_altura/formula", "formula_too_large"]],
    ],
    [
      "more measures than fit",
      (doc) => {
        const one = measureIn(doc, "_altura");
        doc.measures = Object.fromEntries(
          Array.from({ length: PAGE_MAX_MEASURES + 1 }, (_, i) => [`_m${i}`, one]),
        );
      },
      [["/measures", "too_many"]],
    ],
  ])("refuses %s", (_name, change, expected) => {
    expect(pathAndReason(measured(change))).toEqual(expected);
  });

  it("the most measures there can be, each one using the rest, are checked at once", () => {
    const names = Array.from({ length: PAGE_MAX_MEASURES }, (_, i) => `_m${i}`);
    const doc = measured((one) => {
      const { formula: _formula, ...rest } = measureIn(one, "_altura");
      one.measures = Object.fromEntries(
        names.map((name, i) => [
          name,
          { ...rest, formula: call("coalesce", ...names.slice(i + 1).map(uses), uses("lluvia")) },
        ]),
      );
      one.widgets = [];
    });
    // Going through each path, and not each measure once, would double with each one and never end.
    expect(validatePage(doc).ok).toBe(true);
  });
});

describe("hasta dónde llega el otro período (ADR 0312)", () => {
  const comparing = (compare: Json, version = 4) =>
    page((d) => {
      toCurrent(d);
      d.schemaVersion = version;
      data(d, 1).compare = compare;
    });
  const against = { kind: "previous_period" };

  it("version 5 records the point unit independently of the shift", () => {
    const compare = { against: { kind: "shift", unit: "year", amount: 1 }, unit: "week" };
    const result = validatePage(comparing(compare, 5));
    expect(result.ok && result.page.widgets[1]?.data?.compare).toEqual(compare);
    expect(validatePage(comparing(compare, 4)).ok).toBe(false);
    expect(validatePage(comparing({ against, unit: "unknown" }, 5)).ok).toBe(false);
  });

  it("sin decirlo es entero, y se puede pedir hasta el mismo punto", () => {
    expect(validatePage(comparing({ against })).ok).toBe(true);
    const result = validatePage(comparing({ against, until: "same_point" }));
    expect(result.ok && result.page.widgets[1]?.data?.compare).toEqual({
      against,
      until: "same_point",
    });
  });

  it("no acepta otro valor, y no existía antes de la versión 4", () => {
    expect(problems(comparing({ against, until: "ayer" }))[0]?.path).toBe(
      "/widgets/1/data/compare/until",
    );
    expect(validatePage(comparing({ against, until: "same_point" }, 3)).ok).toBe(false);
  });
});

describe("a date grouped by a level (ADR 0332)", () => {
  const monthly = { field: "vendida_el", level: "month" };
  const grouping = (groupBy: unknown[], version = 6) =>
    page((d) => {
      toCurrent(d);
      d.schemaVersion = version;
      shape(d, 1).groupBy = groupBy;
      shape(d, 1).sort = [{ field: "vendida_el", direction: "asc" }];
      data(d, 1).slots = { columns: ["vendida_el", "venta_neta"] };
      delete widget(d, 1).interactions;
      widget(d, 1).options = {};
    });

  it("keeps the level and delivers the field with its own name", () => {
    const result = validatePage(grouping([monthly, "tienda"]));
    expect(result.ok && result.page.widgets[1]?.data?.shape?.groupBy).toEqual([monthly, "tienda"]);
  });

  it("cannot group twice by a column, with a level or without it", () => {
    expect(pathAndReason(grouping([monthly, "vendida_el"]))).toContainEqual([
      "/widgets/1/data/shape/groupBy/1",
      "duplicate_name",
    ]);
  });

  it("takes day, week, month, quarter and year, and nothing else", () => {
    for (const level of ["day", "week", "month", "quarter", "year"]) {
      expect(validatePage(grouping([{ field: "vendida_el", level }])).ok).toBe(true);
    }
    expect(validatePage(grouping([{ field: "vendida_el", level: "hour" }])).ok).toBe(false);
    expect(validatePage(grouping([{ field: "vendida_el" }])).ok).toBe(false);
  });

  it("did not exist before version 6", () => {
    expect(validatePage(grouping([monthly], 5)).ok).toBe(false);
    expect(validatePage(grouping([monthly], 4)).ok).toBe(false);
  });
});

describe("una fórmula en un widget", () => {
  it("anida más que el resto de la página, hasta su propio tope", () => {
    const doc = page((d) => withFormula(longSum(99))(d));
    expect(validatePage(doc).ok).toBe(true);
    const extra = page((d) => {
      withFormula(longSum(99))(d);
      data(d, 1).extra = { total: { shape: shape(d, 1), slots: { values: ["cuenta"] } } };
    });
    expect(validatePage(extra).ok).toBe(true);
  });

  it("una de cien mil niveles se rechaza sin agotar la pila", () => {
    const list = pathAndReason(page((d) => withFormula(longSum(2_000))(d)));
    expect(list).toContainEqual([FORMULA_AT, "formula_too_large"]);
  });

  it("un problema por cada variable y cada nombre que no está", () => {
    const formula = call(
      "add",
      field("a"),
      call("add", field("b"), { kind: "variable", name: "x" }),
    );
    expect(pathAndReason(page((d) => withFormula(formula)(d)))).toEqual([
      [`${FORMULA_AT}/args/0`, "unknown_field"],
      [`${FORMULA_AT}/args/1/args/0`, "unknown_field"],
      [`${FORMULA_AT}/args/1/args/1`, "unknown_variable"],
    ]);
  });

  it("solo entra desde la versión 3", () => {
    const doc = page((d) => {
      withFormula(call("sum", column("venta")))(d);
      d.schemaVersion = 2;
    });
    expect(problems(doc)[0]?.path).toBe("/widgets/1/data/shape/calculated/0/op");
  });

  it("compara con otro período solo si el widget se compara con uno (ADR 0283)", () => {
    const change = withFormula(call("change", call("sum", column("venta"))));
    const comparedTo = (against: Json) =>
      page((d) => {
        change(d);
        data(d, 1).compare = { against };
      });
    expect(validatePage(comparedTo({ kind: "previous_year" })).ok).toBe(true);
    expect(validatePage(comparedTo({ kind: "shift", amount: 2, unit: "month" })).ok).toBe(true);
    const switched = page((d) => {
      change(d);
      obj(d.variables).contra = { type: "comparison", default: null };
      data(d, 1).compare = { against: { kind: "variable", name: "contra" } };
    });
    expect(validatePage(switched).ok).toBe(true);
    // Against another measure there is no other period.
    expect(pathAndReason(comparedTo({ kind: "measure", field: "unidades" }))).toContainEqual([
      FORMULA_AT,
      "formula_not_in_widget",
    ]);
  });

  it("mostrarla o no se guarda tal cual", () => {
    const doc = page((d) => withFormula(call("sum", column("venta")), { showFormula: false })(d));
    expect(validatePage(doc).ok).toBe(true);
  });
});

describe("lo que parece un error y no lo es", () => {
  it("cajas en áreas distintas de un contenedor no se cruzan", () => {
    const doc = page((d) => {
      obj(widget(d, 3).layout).parent = { widget: "w1", area: "a" };
      obj(widget(d, 4).layout).parent = { widget: "w1", area: "b" };
      box(d, 4, "desktop").y = 6;
    });
    expect(validatePage(doc).ok).toBe(true);
  });

  it("una forma solo con calculados trabaja sobre las columnas del dataset", () => {
    const doc = page((d) => {
      data(d, 3).shape = { calculated: [{ name: "acum", op: "cumulative", field: "venta" }] };
      data(d, 3).slots = { axis: ["fecha"], values: ["acum"] };
    });
    expect(validatePage(doc).ok).toBe(true);
  });

  it("un calculado puede usar otro calculado anterior", () => {
    const doc = page((d) => {
      shape(d, 3).calculated = [
        { name: "parte", op: "share", field: "venta_neta" },
        { name: "parte_acum", op: "cumulative", field: "parte" },
      ];
    });
    expect(validatePage(doc).ok).toBe(true);
  });
});

/**
 * An invalid document for each rule, with the exact path and reason. Each case changes a single
 * thing of the five-widget example, so it is the only problem.
 */
const CASES: [string, (doc: Json) => void, string, string, Record<string, unknown>?][] = [
  // Structure.
  ["falta un campo", (d) => delete d.title, "/title", "required"],
  [
    "tipo equivocado",
    (d) => (d.title = 5),
    "/title",
    "wrong_type",
    { expected: ["string"], received: "integer" },
  ],
  ["clave desconocida", (d) => (widget(d, 0).sql = "x"), "/widgets/0/sql", "unknown_key"],
  [
    "valor fuera de la lista",
    (d) => (shape(d, 1).sort = [{ field: "venta_neta", direction: "down" }]),
    "/widgets/1/data/shape/sort/0/direction",
    "not_allowed",
    { allowed: ["asc", "desc"] },
  ],
  [
    "discriminador desconocido",
    (d) => (obj(d.variables).periodo = { type: "fecha", default: null }),
    "/variables/periodo/type",
    "not_allowed",
  ],
  ["texto vacío", (d) => (d.title = ""), "/title", "too_short", { minimum: 1, inclusive: true }],
  ["texto largo", (d) => (d.title = "x".repeat(201)), "/title", "too_long", { maximum: 200 }],
  ["número chico", (d) => (box(d, 0, "desktop").w = 0), "/widgets/0/layout/desktop/w", "too_small"],
  [
    "número grande",
    (d) => (box(d, 0, "desktop").w = 13),
    "/widgets/0/layout/desktop/w",
    "too_large",
    { maximum: 12 },
  ],
  [
    "no entero",
    (d) => (box(d, 0, "desktop").h = 1.5),
    "/widgets/0/layout/desktop/h",
    "wrong_type",
    { expected: ["integer"] },
  ],
  [
    "lista vacía",
    (d) => (data(d, 0).slots = { value: [] }),
    "/widgets/0/data/slots/value",
    "too_few",
  ],
  [
    "lista larga",
    (d) => (shape(d, 1).groupBy = Array.from({ length: 11 }, (_, i) => `c${i}`)),
    "/widgets/1/data/shape/groupBy",
    "too_many",
  ],
  [
    "forma de texto",
    (d) => (obj(obj(d.datasets).ventas_diarias).id = "ventas"),
    "/datasets/ventas_diarias/id",
    "bad_format",
  ],
  [
    "nombre de clave inválido, con / escapado",
    (d) => (obj(d.variables)["mi/periodo"] = { type: "text", default: null }),
    "/variables/mi~1periodo",
    "bad_name",
  ],
  [
    "unión llana con otro tipo",
    (d) => (obj(data(d, 0).params).canal = { kind: "value", value: { a: 1 } }),
    "/widgets/0/data/params/canal/value",
    "wrong_type",
    { expected: ["string", "number", "boolean", "null", "array"], received: "object" },
  ],
  [
    "falta la disposición de un punto de quiebre",
    (d) => delete obj(widget(d, 0).layout).phone,
    "/widgets/0/layout/phone",
    "required",
  ],
  // Cross rules.
  ["identificador repetido", (d) => (widget(d, 1).id = "w1"), "/widgets/1/id", "duplicate_id"],
  [
    "dataset no declarado",
    (d) => (data(d, 2).dataset = "ventas_mensuales"),
    "/widgets/2/data/dataset",
    "unknown_dataset",
    { name: "ventas_mensuales" },
  ],
  [
    "variable no declarada",
    (d) => (obj(data(d, 3).params).rango = { kind: "variable", name: "periodo_x" }),
    "/widgets/3/data/params/rango/name",
    "unknown_variable",
    { name: "periodo_x" },
  ],
  [
    "variable de otro tipo",
    (d) => (data(d, 0).compare = { against: { kind: "variable", name: "periodo" } }),
    "/widgets/0/data/compare/against/name",
    "wrong_variable_type",
    { name: "periodo", expected: ["comparison"], actual: "date_range" },
  ],
  [
    "se sale de la grilla",
    (d) => (box(d, 4, "tablet").x = 6),
    "/widgets/4/layout/tablet",
    "outside_grid",
    { columns: 12 },
  ],
  [
    "se cruza con otro",
    (d) => (box(d, 2, "desktop").y = 4),
    "/widgets/2/layout/desktop",
    "overlap",
    { widget: "w2", breakpoint: "desktop" },
  ],
  [
    "contenedor que no existe",
    (d) => (obj(widget(d, 4).layout).parent = { widget: "pestanas", area: "uno" }),
    "/widgets/4/layout/parent/widget",
    "unknown_widget",
  ],
  [
    "contenedor de sí mismo",
    (d) => (obj(widget(d, 4).layout).parent = { widget: "w5", area: "uno" }),
    "/widgets/4/layout/parent/widget",
    "parent_cycle",
  ],
  [
    "campo que la forma no entrega",
    (d) => (data(d, 1).slots = { rows: ["tienda"], values: ["venta_bruta"] }),
    "/widgets/1/data/slots/values/0",
    "unknown_field",
    { name: "venta_bruta" },
  ],
  [
    "orden por un campo que la forma no entrega",
    (d) => (shape(d, 3).sort = [{ field: "dia", direction: "asc" }]),
    "/widgets/3/data/shape/sort/0/field",
    "unknown_field",
  ],
  [
    "calculado sobre una medida que no existe",
    (d) => (shape(d, 0).calculated = [{ name: "parte", op: "share", field: "venta" }]),
    "/widgets/0/data/shape/calculated/0/field",
    "unknown_field",
  ],
  [
    "medida repetida",
    (d) =>
      (shape(d, 1).measures = [
        { name: "venta_neta", agg: "sum", field: "venta_neta" },
        { name: "venta_neta", agg: "max", field: "venta_neta" },
      ]),
    "/widgets/1/data/shape/measures/1/name",
    "duplicate_name",
  ],
  [
    "rango al revés",
    (d) =>
      (obj(obj(d.variables).periodo).default = {
        kind: "fixed",
        from: "2026-03-10",
        to: "2026-03-01",
      }),
    "/variables/periodo/default/to",
    "range_reversed",
  ],
  [
    "días sin last_days",
    (d) =>
      (obj(obj(d.variables).periodo).default = {
        kind: "relative",
        preset: "this_week",
        days: 3,
        previous: false,
      }),
    "/variables/periodo/default/days",
    "days_mismatch",
  ],
  [
    "fecha que no existe",
    (d) =>
      (obj(d.variables).corte = { type: "date", default: { kind: "fixed", value: "2026-02-30" } }),
    "/variables/corte/default/value",
    "invalid_date",
  ],
  [
    "lista con elementos de otro tipo",
    (d) => (obj(d.variables).tiendas = { type: "list", itemType: "number", default: ["a"] }),
    "/variables/tiendas/default/0",
    "item_type_mismatch",
  ],
  [
    "demasiadas opciones",
    (d) =>
      (widget(d, 3).options = Object.fromEntries(
        Array.from({ length: 101 }, (_, i) => [`o${i}`, i]),
      )),
    "/widgets/3/options",
    "too_many",
  ],
  [
    "demasiados datasets",
    (d) =>
      (d.datasets = Object.fromEntries(
        ["ventas_diarias", ...Array.from({ length: 50 }, (_, i) => `d${i}`)].map((k) => [
          k,
          { id: "0195f3a0-7c1e-7a10-8b2c-4d5e6f708192" },
        ]),
      )),
    "/datasets",
    "too_many",
    { maximum: 50 },
  ],
  [
    "demasiadas variables",
    (d) => {
      for (let i = 0; i < 50; i += 1) obj(d.variables)[`v${i}`] = { type: "text", default: null };
    },
    "/variables",
    "too_many",
  ],
  [
    "demasiados parámetros",
    (d) =>
      (data(d, 0).params = Object.fromEntries(
        Array.from({ length: 51 }, (_, i) => [`p${i}`, { kind: "value", value: i }]),
      )),
    "/widgets/0/data/params",
    "too_many",
  ],
  [
    "demasiadas ranuras",
    (d) =>
      (data(d, 3).slots = Object.fromEntries(
        Array.from({ length: 21 }, (_, i) => [`r${i}`, ["fecha"]]),
      )),
    "/widgets/3/data/slots",
    "too_many",
  ],
  [
    "variable no declarada en la visibilidad",
    (d) => (widget(d, 2).visibleWhen = [{ kind: "variable_set", name: "nada" }]),
    "/widgets/2/visibleWhen/0/name",
    "unknown_variable",
  ],
  [
    "variable no declarada al escribir",
    (d) =>
      (widget(d, 4).interactions = [{ on: "select", action: "set_variable", variable: "tienda" }]),
    "/widgets/4/interactions/0/variable",
    "unknown_variable",
  ],
  [
    "variable no declarada al limpiar",
    (d) =>
      (widget(d, 4).interactions = [
        { on: "reset", action: "clear_variables", variables: ["periodo", "nada"] },
      ]),
    "/widgets/4/interactions/0/variables/1",
    "unknown_variable",
  ],
  [
    "variable no declarada en un filtro",
    (d) =>
      (shape(d, 1).filters = [
        { field: "tienda", op: "eq", value: { kind: "variable", name: "tienda" } },
      ]),
    "/widgets/1/data/shape/filters/0/value/name",
    "unknown_variable",
  ],
  [
    "variable no declarada al pasar a otra página",
    (d) =>
      (widget(d, 4).interactions = [
        {
          on: "open",
          action: "open_page",
          page: "0195f3a0-7c1e-7a12-a4e5-f60718293a4b",
          pass: { periodo: { kind: "variable", name: "rango" } },
        },
      ]),
    "/widgets/4/interactions/0/pass/periodo/name",
    "unknown_variable",
  ],
  [
    "columna repetida al agrupar",
    (d) => (shape(d, 1).groupBy = ["tienda", "tienda"]),
    "/widgets/1/data/shape/groupBy/1",
    "duplicate_name",
  ],
  [
    "calculado con el nombre de una medida",
    (d) => (shape(d, 0).calculated = [{ name: "venta_neta", op: "share", field: "venta_neta" }]),
    "/widgets/0/data/shape/calculated/0/name",
    "duplicate_name",
  ],
  [
    "calculado sobre una columna de agrupación",
    (d) => (shape(d, 1).calculated = [{ name: "acum", op: "cumulative", field: "tienda" }]),
    "/widgets/1/data/shape/calculated/0/field",
    "unknown_field",
  ],
  // The shapes the shape engine cannot apply with any dataset (ADR 0163).
  [
    "calculado que nombra a uno declarado después",
    (d) =>
      (shape(d, 1).calculated = [
        { name: "parte_acum", op: "share", field: "acum" },
        { name: "acum", op: "cumulative", field: "venta_neta" },
      ]),
    "/widgets/1/data/shape/calculated/0/field",
    "unknown_field",
    { name: "acum" },
  ],
  [
    "sin groupBy ni measures, calculado que nombra a uno declarado después",
    (d) =>
      (data(d, 3).shape = {
        calculated: [
          { name: "parte_acum", op: "share", field: "acum" },
          { name: "acum", op: "cumulative", field: "venta" },
        ],
      }),
    "/widgets/3/data/shape/calculated/0/field",
    "unknown_field",
    { name: "acum" },
  ],
  [
    "sin groupBy ni measures, calculado que se nombra a sí mismo",
    (d) =>
      (data(d, 3).shape = { calculated: [{ name: "venta", op: "cumulative", field: "venta" }] }),
    "/widgets/3/data/shape/calculated/0/field",
    "unknown_field",
    { name: "venta" },
  ],
  [
    "sin groupBy ni measures, razón cuyo divisor es ella misma",
    (d) =>
      (data(d, 3).shape = {
        calculated: [{ name: "margen", op: "ratio", numerator: "venta", denominator: "margen" }],
      }),
    "/widgets/3/data/shape/calculated/0/denominator",
    "unknown_field",
    { name: "margen" },
  ],
  [
    "sin groupBy ni measures, forma adicional con un calculado que nombra a uno declarado después",
    (d) =>
      (data(d, 0).extra = {
        trend: {
          shape: {
            calculated: [
              { name: "margen", op: "ratio", numerator: "venta", denominator: "acum" },
              { name: "acum", op: "cumulative", field: "costo" },
            ],
          },
          slots: { values: ["margen"] },
        },
      }),
    "/widgets/0/data/extra/trend/shape/calculated/0/denominator",
    "unknown_field",
    { name: "acum" },
  ],
  // The fourth shape, from the review: a filter's field is a dataset column.
  [
    "sin groupBy ni measures, calculado con el nombre del campo de un filtro",
    (d) =>
      (data(d, 3).shape = {
        filters: [{ field: "margen", op: "not_null" }],
        calculated: [{ name: "margen", op: "share", field: "venta" }],
      }),
    "/widgets/3/data/shape/calculated/0/name",
    "duplicate_name",
    { name: "margen" },
  ],
  [
    "sin groupBy ni measures, calculado con el nombre del campo de un filtro por variable",
    (d) =>
      (data(d, 3).shape = {
        filters: [
          { field: "venta", op: "gt", value: { kind: "value", value: 0 } },
          { field: "acum", op: "between", value: { kind: "variable", name: "periodo" } },
        ],
        calculated: [
          { name: "parte", op: "share", field: "venta" },
          { name: "acum", op: "cumulative", field: "venta" },
        ],
      }),
    "/widgets/3/data/shape/calculated/1/name",
    "duplicate_name",
    { name: "acum" },
  ],
  [
    "sin groupBy ni measures, calculado con el nombre del campo de un filtro, en una forma adicional",
    (d) =>
      (data(d, 0).extra = {
        trend: {
          shape: {
            filters: [{ field: "acum", op: "gt", value: { kind: "value", value: 0 } }],
            calculated: [{ name: "acum", op: "cumulative", field: "costo" }],
          },
          slots: { values: ["acum"] },
        },
      }),
    "/widgets/0/data/extra/trend/shape/calculated/0/name",
    "duplicate_name",
    { name: "acum" },
  ],
  // A per-row formula names dataset columns: that name is already taken.
  [
    "sin groupBy ni measures, calculado con el nombre de una columna que usa una fórmula",
    (d) => {
      toCurrent(d);
      data(d, 3).shape = {
        calculated: [
          { name: "doble", op: "formula", formula: { kind: "column", name: "costo" } },
          { name: "costo", op: "share", field: "venta" },
        ],
      };
    },
    "/widgets/3/data/shape/calculated/1/name",
    "duplicate_name",
    { name: "costo" },
  ],
  [
    "resto sin groupBy ni measures",
    (d) => (data(d, 3).shape = { limit: { count: 5, rest: true } }),
    "/widgets/3/data/shape/limit/rest",
    "rest_needs_measures",
  ],
  [
    "resto sin groupBy ni measures, en una forma adicional",
    (d) =>
      (data(d, 0).extra = {
        top: { shape: { limit: { count: 5, rest: true } }, slots: { values: ["venta"] } },
      }),
    "/widgets/0/data/extra/top/shape/limit/rest",
    "rest_needs_measures",
  ],
  [
    "orden por un acumulado",
    (d) => {
      shape(d, 1).calculated = [{ name: "acum", op: "cumulative", field: "venta_neta" }];
      shape(d, 1).sort = [{ field: "acum", direction: "desc" }];
    },
    "/widgets/1/data/shape/sort/0/field",
    "sort_by_cumulative",
    { name: "acum" },
  ],
  [
    "orden por un calculado que sale de un acumulado",
    (d) => {
      shape(d, 1).calculated = [
        { name: "acum", op: "cumulative", field: "venta_neta" },
        { name: "avance", op: "ratio", numerator: "acum", denominator: "venta_neta" },
        { name: "parte_avance", op: "share", field: "avance" },
      ];
      shape(d, 1).sort = [
        { field: "tienda", direction: "asc" },
        { field: "parte_avance", direction: "desc" },
      ];
    },
    "/widgets/1/data/shape/sort/1/field",
    "sort_by_cumulative",
    { name: "parte_avance" },
  ],
  [
    "sin groupBy ni measures, orden por un acumulado",
    (d) =>
      (data(d, 3).shape = {
        calculated: [{ name: "acum", op: "cumulative", field: "venta" }],
        sort: [{ field: "acum", direction: "asc" }],
      }),
    "/widgets/3/data/shape/sort/0/field",
    "sort_by_cumulative",
    { name: "acum" },
  ],
  [
    "orden por una variable de campo con un candidato acumulado",
    (d) => {
      obj(d.variables).metrica = {
        type: "field",
        choices: [{ field: "venta_neta" }, { field: "acum" }],
        default: "venta_neta",
      };
      shape(d, 1).calculated = [{ name: "acum", op: "cumulative", field: "venta_neta" }];
      shape(d, 1).sort = [{ field: { kind: "variable", name: "metrica" }, direction: "desc" }];
    },
    "/widgets/1/data/shape/sort/0/field",
    "sort_by_cumulative",
    { name: "acum", variable: "metrica" },
  ],
  [
    "orden por un acumulado, en una forma adicional",
    (d) =>
      (data(d, 0).extra = {
        trend: {
          shape: {
            groupBy: ["fecha"],
            measures: [{ name: "venta", agg: "sum", field: "venta" }],
            calculated: [{ name: "acum", op: "cumulative", field: "venta" }],
            sort: [{ field: "acum", direction: "asc" }],
          },
          slots: { values: ["acum"] },
        },
      }),
    "/widgets/0/data/extra/trend/shape/sort/0/field",
    "sort_by_cumulative",
    { name: "acum" },
  ],
  [
    "orden por una fórmula que lleva un acumulado",
    (d) => {
      withFormula(call("running", field("venta_neta")))(d);
      shape(d, 1).sort = [{ field: "cuenta", direction: "desc" }];
    },
    "/widgets/1/data/shape/sort/0/field",
    "sort_by_cumulative",
    { name: "cuenta" },
  ],
  [
    "orden por una fórmula que usa un acumulado",
    (d) => {
      toCurrent(d);
      shape(d, 1).calculated = [
        { name: "acum", op: "cumulative", field: "venta_neta" },
        { name: "doble", op: "formula", formula: call("add", field("acum"), field("acum")) },
      ];
      shape(d, 1).sort = [{ field: "doble", direction: "desc" }];
    },
    "/widgets/1/data/shape/sort/0/field",
    "sort_by_cumulative",
    { name: "doble" },
  ],
  [
    "fórmula con una medida que no está",
    withFormula(call("abs", field("otra"))),
    `${FORMULA_AT}/args/0`,
    "unknown_field",
    { name: "otra" },
  ],
  [
    "fórmula que se nombra a sí misma",
    withFormula(call("abs", field("cuenta"))),
    `${FORMULA_AT}/args/0`,
    "unknown_field",
    { name: "cuenta" },
  ],
  [
    "fórmula con una medida que no está, sin agrupar",
    (d) => {
      toCurrent(d);
      const formula = call("abs", field("venta"));
      data(d, 3).shape = { calculated: [{ name: "cuenta", op: "formula", formula }] };
    },
    "/widgets/3/data/shape/calculated/0/formula/args/0",
    "unknown_field",
    { name: "venta" },
  ],
  [
    "fórmula con una variable que no está",
    withFormula(call("multiply", field("venta_neta"), { kind: "variable", name: "meta" })),
    `${FORMULA_AT}/args/1`,
    "unknown_variable",
    { name: "meta" },
  ],
  [
    "fórmula con una variable de más de un valor",
    withFormula(call("multiply", field("venta_neta"), { kind: "variable", name: "periodo" })),
    `${FORMULA_AT}/args/1`,
    "wrong_variable_type",
    { name: "periodo", actual: "date_range" },
  ],
  [
    "fórmula demasiado grande",
    withFormula(longSum(120)),
    FORMULA_AT,
    "formula_too_large",
    { maximum: 500 },
  ],
  [
    "fórmula con la tabla de un modelo",
    withFormula(call("sum", { kind: "column", table: "ventas", name: "venta" })),
    `${FORMULA_AT}/args/0`,
    "formula_not_in_widget",
    { what: "table" },
  ],
  [
    "fórmula que cuenta las filas de una tabla",
    withFormula(call("countrows", { kind: "table", name: "ventas" })),
    `${FORMULA_AT}/args/0`,
    "formula_not_in_widget",
    { what: "table" },
  ],
  [
    "fórmula que compara con otro período",
    withFormula(call("change", field("venta_neta"))),
    FORMULA_AT,
    "formula_not_in_widget",
    { what: "comparison" },
  ],
  [
    "a measure of the page that uses itself",
    (d) => {
      toCurrent(d);
      d.schemaVersion = 8;
      d.models = { clima: { id: "0195f3a0-7c1e-7a10-8b2c-4d5e6f708192" } };
      d.measures = { _agua: { model: "clima", label: "Agua", formula: field("_agua") } };
    },
    "/measures/_agua/formula",
    "formula_cycle",
    { name: "_agua" },
  ],
  [
    "comparación con una medida que la forma no entrega",
    (d) => (data(d, 0).compare = { against: { kind: "measure", field: "meta" } }),
    "/widgets/0/data/compare/against/field",
    "unknown_field",
  ],
  [
    "fecha que no existe en un rango",
    (d) =>
      (obj(obj(d.variables).periodo).default = {
        kind: "fixed",
        from: "2026-02-30",
        to: "2026-03-01",
      }),
    "/variables/periodo/default/from",
    "invalid_date",
  ],
  [
    "fecha que no existe al final de un rango",
    (d) =>
      (obj(obj(d.variables).periodo).default = {
        kind: "fixed",
        from: "2026-02-01",
        to: "2026-02-29",
      }),
    "/variables/periodo/default/to",
    "invalid_date",
  ],
  [
    "last_days sin días",
    (d) =>
      (obj(obj(d.variables).periodo).default = {
        kind: "relative",
        preset: "last_days",
        days: null,
        previous: true,
      }),
    "/variables/periodo/default/days",
    "days_mismatch",
  ],
  [
    "tabulador en el título de la página",
    (d) => (d.title = "Ven\ttas"),
    "/title",
    "control_character",
  ],
  [
    "separador de línea en una etiqueta",
    (d) => (obj(obj(d.variables).periodo).label = "Per\u2028íodo"),
    "/variables/periodo/label",
    "control_character",
  ],
  [
    "se cruza con otro dentro del mismo contenedor y área",
    (d) => {
      obj(widget(d, 3).layout).parent = { widget: "w1", area: "a" };
      obj(widget(d, 4).layout).parent = { widget: "w1", area: "a" };
      box(d, 4, "desktop").y = 6;
    },
    "/widgets/4/layout/desktop",
    "overlap",
    { widget: "w4", breakpoint: "desktop" },
  ],
  [
    "salto de línea en un título",
    (d) => (widget(d, 1).title = "Por\ntienda"),
    "/widgets/1/title",
    "control_character",
  ],
  // From the review (ADR 0151, «Changes from the review»).
  [
    "lista de números con un texto: la ruta es la del elemento que no calza",
    (d) => (obj(d.variables).tiendas = { type: "list", itemType: "number", default: [1, "a"] }),
    "/variables/tiendas/default/1",
    "item_type_mismatch",
    { expected: "number" },
  ],
  [
    "between con un valor suelto",
    (d) =>
      (shape(d, 1).filters = [
        { field: "tienda", op: "between", value: { kind: "value", value: 5 } },
      ]),
    "/widgets/1/data/shape/filters/0/value/value",
    "wrong_type",
    { expected: ["array"], received: "integer" },
  ],
  [
    "between con tres valores",
    (d) =>
      (shape(d, 1).filters = [
        { field: "tienda", op: "between", value: { kind: "value", value: [1, 2, 3] } },
      ]),
    "/widgets/1/data/shape/filters/0/value/value",
    "too_many",
    { maximum: 2 },
  ],
  [
    "eq con una lista",
    (d) =>
      (shape(d, 1).filters = [
        { field: "tienda", op: "eq", value: { kind: "value", value: ["a", "b"] } },
      ]),
    "/widgets/1/data/shape/filters/0/value/value",
    "wrong_type",
    { expected: ["string", "number", "boolean"], received: "array" },
  ],
  [
    "in con un valor suelto",
    (d) =>
      (shape(d, 1).filters = [{ field: "tienda", op: "in", value: { kind: "value", value: "a" } }]),
    "/widgets/1/data/shape/filters/0/value/value",
    "wrong_type",
    { expected: ["array"], received: "string" },
  ],
  [
    "in con una variable que no es una lista",
    (d) =>
      (shape(d, 1).filters = [
        { field: "tienda", op: "in", value: { kind: "variable", name: "periodo" } },
      ]),
    "/widgets/1/data/shape/filters/0/value/name",
    "wrong_variable_type",
    { name: "periodo", expected: ["list"], actual: "date_range" },
  ],
  [
    "eq con una variable de rango",
    (d) =>
      (shape(d, 1).filters = [
        { field: "fecha", op: "eq", value: { kind: "variable", name: "periodo" } },
      ]),
    "/widgets/1/data/shape/filters/0/value/name",
    "wrong_variable_type",
    { actual: "date_range" },
  ],
  [
    "U+0000 en la descripción",
    (d) => (d.description = "a\u0000b"),
    "/description",
    "unstorable_text",
  ],
  [
    "medio par sustituto en una opción",
    (d) => (widget(d, 0).options = { nota: "a\ud800b" }),
    "/widgets/0/options/nota",
    "unstorable_text",
  ],
  // The reserve of the summary (ADR 0151, «Changes after the review (reservation)»):
  // 1. Another shape of the same dataset.
  [
    "un total que nombra un campo que su forma no entrega",
    (d) =>
      (data(d, 1).extra = {
        totals: {
          shape: { measures: [{ name: "ticket", agg: "avg", field: "ticket" }] },
          slots: { values: ["venta_neta"] },
        },
      }),
    "/widgets/1/data/extra/totals/slots/values/0",
    "unknown_field",
    { name: "venta_neta" },
  ],
  [
    "una forma adicional sin forma",
    (d) => (data(d, 1).extra = { totals: { slots: { values: ["venta_neta"] } } }),
    "/widgets/1/data/extra/totals/shape",
    "required",
  ],
  [
    "una forma adicional con una variable de filtro de otro tipo",
    (d) =>
      (data(d, 1).extra = {
        totals: {
          shape: {
            filters: [{ field: "tienda", op: "in", value: { kind: "variable", name: "periodo" } }],
            measures: [{ name: "venta_neta", agg: "sum", field: "venta_neta" }],
          },
          slots: { values: ["venta_neta"] },
        },
      }),
    "/widgets/1/data/extra/totals/shape/filters/0/value/name",
    "wrong_variable_type",
  ],
  [
    "demasiadas formas adicionales",
    (d) =>
      (data(d, 1).extra = Object.fromEntries(
        Array.from({ length: 11 }, (_, i) => [
          `f${i}`,
          { shape: { measures: [{ name: "n", agg: "count_rows" }] }, slots: { values: ["n"] } },
        ]),
      )),
    "/widgets/1/data/extra",
    "too_many",
    { maximum: 10 },
  ],
  // 2. Counting rows.
  [
    "contar filas no lleva columna",
    (d) => (shape(d, 1).measures = [{ name: "venta_neta", agg: "count_rows", field: "venta" }]),
    "/widgets/1/data/shape/measures/0/field",
    "unknown_key",
  ],
  [
    "las demás agregaciones piden su columna",
    (d) => (shape(d, 1).measures = [{ name: "venta_neta", agg: "count" }]),
    "/widgets/1/data/shape/measures/0/field",
    "required",
  ],
  // 3. A variable in the place of a field.
  [
    "un candidato de la variable de campo que la forma no entrega",
    (d) => {
      withMetric(d);
      shape(d, 1).measures = [{ name: "venta_neta", agg: "sum", field: "venta_neta" }];
      data(d, 1).slots = { rows: ["tienda"], values: [metric] };
    },
    "/widgets/1/data/slots/values/0",
    "unknown_field",
    { name: "unidades", variable: "metrica" },
  ],
  [
    "una variable que no es de campo en el lugar de un campo",
    (d) =>
      (data(d, 1).slots = { rows: ["tienda"], values: [{ kind: "variable", name: "periodo" }] }),
    "/widgets/1/data/slots/values/0/name",
    "wrong_variable_type",
    { expected: ["field"], actual: "date_range" },
  ],
  [
    "ordenar por una variable de campo con un candidato que la forma no entrega",
    (d) => {
      withMetric(d);
      shape(d, 2).sort = [{ field: metric, direction: "desc" }];
    },
    "/widgets/2/data/shape/sort/0/field",
    "unknown_field",
    { name: "unidades", variable: "metrica" },
  ],
  [
    "el valor por defecto de una variable de campo no es un candidato",
    (d) => {
      withMetric(d);
      obj(obj(d.variables).metrica).default = "margen";
    },
    "/variables/metrica/default",
    "not_allowed",
    { allowed: ["venta_neta", "unidades"] },
  ],
  [
    "un candidato repetido",
    (d) => {
      withMetric(d);
      obj(obj(d.variables).metrica).choices = [{ field: "venta_neta" }, { field: "venta_neta" }];
    },
    "/variables/metrica/choices/1/field",
    "duplicate_name",
  ],
  [
    "una variable de campo sin valor por defecto",
    (d) => {
      withMetric(d);
      obj(obj(d.variables).metrica).default = null;
    },
    "/variables/metrica/default",
    "wrong_type",
    { expected: ["string"], received: "null" },
  ],
  [
    "salto de línea en la etiqueta de un candidato",
    (d) => {
      withMetric(d);
      obj(obj(d.variables).metrica).choices = [{ field: "venta_neta", label: "Venta\nneta" }];
    },
    "/variables/metrica/choices/0/label",
    "control_character",
  ],
  // 4. The chosen point.
  [
    "pasar un campo del punto que la forma no entrega",
    (d) =>
      (widget(d, 1).interactions = [
        {
          on: "select",
          action: "open_page",
          page: otherPage,
          pass: { tienda: { kind: "point", field: "marca" } },
        },
      ]),
    "/widgets/1/interactions/0/pass/tienda/field",
    "unknown_field",
    { name: "marca" },
  ],
  [
    "pasar un campo del punto desde un widget sin datos",
    (d) => {
      delete widget(d, 4).data;
      widget(d, 4).interactions = [
        {
          on: "select",
          action: "open_page",
          page: otherPage,
          pass: { tienda: { kind: "point", field: "tienda" } },
        },
      ];
    },
    "/widgets/4/interactions/0/pass/tienda/field",
    "unknown_field",
  ],
  [
    "la selección cruzada toma un campo que la forma no entrega",
    (d) => {
      obj(d.variables).tienda = { type: "choice", default: null };
      widget(d, 1).interactions = [
        {
          on: "select",
          action: "set_variable",
          variable: "tienda",
          from: { kind: "point", field: "marca" },
        },
      ];
    },
    "/widgets/1/interactions/0/from/field",
    "unknown_field",
  ],
  [
    "un punto en un parámetro de dataset",
    (d) => (obj(data(d, 1).params).tienda = { kind: "point", field: "tienda" }),
    "/widgets/1/data/params/tienda/kind",
    "not_allowed",
    { allowed: ["variable", "value"] },
  ],
  // 5. Levels of `options`.
  [
    "un nivel más que el tope de options",
    (d) => (widget(d, 3).options = { a: nest(PAGE_OPTIONS_MAX_DEPTH) }),
    `/widgets/3/options${"/a".repeat(PAGE_OPTIONS_MAX_DEPTH)}`,
    "too_deep",
    { maximum: PAGE_OPTIONS_MAX_DEPTH },
  ],
  // Minor items from the review report.
  [
    "K10: una fecha del año 0",
    (d) =>
      (obj(d.variables).corte = { type: "date", default: { kind: "fixed", value: "0000-01-01" } }),
    "/variables/corte/default/value",
    "invalid_date",
  ],
  [
    "K10: 40 niveles en options son un solo problema",
    (d) => (widget(d, 0).options = { a: nest(40) }),
    `/widgets/0/options${"/a".repeat(PAGE_OPTIONS_MAX_DEPTH)}`,
    "too_deep",
    { maximum: PAGE_OPTIONS_MAX_DEPTH },
  ],
  [
    "K8: demasiados valores en pass",
    (d) =>
      (widget(d, 4).interactions = [
        {
          on: "open",
          action: "open_page",
          page: otherPage,
          pass: Object.fromEntries(
            Array.from({ length: 51 }, (_, i) => [`v${i}`, { kind: "value", value: i }]),
          ),
        },
      ]),
    "/widgets/4/interactions/0/pass",
    "too_many",
    { maximum: 50 },
  ],
  [
    "K9: Infinity (1e999 en JSON) no es un número de JSON",
    (d) => (obj(d.variables).tope = JSON.parse('{"type":"number","default":1e999}')),
    "/variables/tope/default",
    "wrong_type",
    { expected: ["number"], received: "non_finite_number" },
  ],
  [
    "K9: NaN tampoco",
    (d) => (box(d, 0, "desktop").h = Number.NaN),
    "/widgets/0/layout/desktop/h",
    "wrong_type",
    { expected: ["number"], received: "non_finite_number" },
  ],
  // The link with a model (version 2).
  [
    "modelo que no se declaró",
    (d) =>
      withModel(d, (m) => {
        m.model = "compras";
      }),
    "/widgets/1/modelData/model",
    "unknown_model",
    { name: "compras" },
  ],
  [
    "datos de un dataset y de un modelo a la vez",
    (d) => {
      const kept = structuredClone(widget(d, 1).data);
      withModel(d);
      widget(d, 1).data = kept;
    },
    "/widgets/1/modelData",
    "two_data_sources",
  ],
  [
    "una ranura con algo que la pregunta no pide",
    (d) =>
      withModel(d, (m) => {
        m.slots = { columns: ["margen"] };
      }),
    "/widgets/1/modelData/slots/columns/0",
    "unknown_field",
    { name: "margen" },
  ],
  [
    "la misma medida dos veces",
    (d) =>
      withModel(d, (m) => {
        m.measures = ["venta", "venta"];
        m.slots = { columns: ["venta"] };
      }),
    "/widgets/1/modelData/measures/1",
    "duplicate_name",
  ],
  [
    "un filtro con una variable que no existe",
    (d) =>
      withModel(d, (m) => {
        m.filters = [{ field: "region", op: "eq", value: { kind: "variable", name: "zona" } }];
      }),
    "/widgets/1/modelData/filters/0/value/name",
    "unknown_variable",
  ],
  [
    "clave de modelos en una página de la versión 1",
    (d) => (d.models = {}),
    "/models",
    "unknown_key",
  ],
];

describe("un documento inválido devuelve la ruta y la razón de cada error", () => {
  it.each(CASES)("%s", (_name, change, path, reason, params) => {
    const found = problems(page(change));
    expect(found.map((p) => [p.path, p.reason])).toEqual([[path, reason]]);
    if (params) expect(found[0]?.params).toMatchObject(params);
  });

  it("cada razón propia de la página tiene su caso", () => {
    const covered = new Set(CASES.map((c) => c[3]));
    // These are tested apart, with documents that do not come from the example. `code_not_allowed`
    // is a warning: it is tested in «el detector avisa y no rechaza».
    for (const reason of ["document_too_large", "too_deep", "not_json", "code_not_allowed"]) {
      covered.add(reason);
    }
    // Of the widgets over a model of today's version: in the cases of ADR 0430 and 0431.
    covered.add("before_and_compare");
    expect(PAGE_PROBLEM_REASONS.filter((r) => !covered.has(r))).toEqual([]);
  });

  it("between con un rango o una lista, y eq con un valor suelto, validan", () => {
    const doc = page((d) => {
      obj(d.variables).marcas = { type: "list", itemType: "text", default: null };
      shape(d, 1).filters = [
        { field: "fecha", op: "between", value: { kind: "variable", name: "periodo" } },
        { field: "venta", op: "between", value: { kind: "value", value: [10, 20] } },
        { field: "marca", op: "not_in", value: { kind: "variable", name: "marcas" } },
        { field: "marca", op: "in", value: { kind: "value", value: ["a", "b"] } },
        { field: "tienda", op: "ne", value: { kind: "value", value: "<Sin asignar>" } },
      ];
    });
    expect(validatePage(doc).ok).toBe(true);
  });

  // `JSON.parse` creates `__proto__` as an own key, and a Zod map discards it without warning.
  it.each([
    ["en un mapa (variables)", '"variables":{', "/variables/__proto__"],
    ["en las opciones", '"options":{', "/widgets/0/options/__proto__"],
    ["en un objeto estricto, una sola vez", '{"schemaVersion"', "/__proto__"],
  ])("la clave __proto__ %s da error con su ruta", (_name, anchor, path) => {
    const text = JSON.stringify(page());
    expect(text).toContain(anchor);
    const extra = anchor.endsWith("{") ? '"__proto__":{"type":"text","default":null},' : "";
    const doc: unknown = JSON.parse(
      extra
        ? text.replace(anchor, anchor + extra)
        : text.replace(anchor, '{"__proto__":1,"schemaVersion"'),
    );
    expect(pathAndReason(doc)).toEqual([[path, "unknown_key"]]);
  });

  it("un ciclo a través de otro widget se dice en los dos", () => {
    const doc = page((d) => {
      obj(widget(d, 3).layout).parent = { widget: "w5", area: "a" };
      obj(widget(d, 4).layout).parent = { widget: "w4", area: "a" };
    });
    expect(pathAndReason(doc)).toEqual([
      ["/widgets/3/layout/parent/widget", "parent_cycle"],
      ["/widgets/4/layout/parent/widget", "parent_cycle"],
    ]);
  });

  it("junta todos los problemas de la misma vuelta", () => {
    const doc = page((d) => {
      d.title = "";
      box(d, 0, "desktop").w = 13;
      widget(d, 2).extra = true;
    });
    expect(pathAndReason(doc)).toEqual([
      ["/title", "too_short"],
      ["/widgets/0/layout/desktop/w", "too_large"],
      ["/widgets/2/extra", "unknown_key"],
    ]);
  });

  it("las reglas cruzadas esperan a que la estructura pase", () => {
    const doc = page((d) => {
      d.title = 5;
      widget(d, 1).id = "w1";
    });
    expect(pathAndReason(doc)).toEqual([["/title", "wrong_type"]]);
    doc.title = "Ventas";
    expect(pathAndReason(doc)).toEqual([["/widgets/1/id", "duplicate_id"]]);
  });

  it("corta en el tope y lo dice", () => {
    const doc = page((d) => {
      d.widgets = Array.from({ length: 150 }, () => ({}));
    });
    const found = problems(doc);
    expect(found).toHaveLength(MAX_DOCUMENT_PROBLEMS + 1);
    expect(found.at(-1)).toEqual({
      path: "",
      reason: "too_many_problems",
      params: { shown: MAX_DOCUMENT_PROBLEMS },
    });
  });
});

describe("versión del esquema", () => {
  it("una versión más nueva que la app no se acepta, y se dice", () => {
    expect(problems(page((d) => (d.schemaVersion = 10)))).toEqual([
      {
        path: "/schemaVersion",
        reason: "newer_version",
        params: { schemaVersion: 10, currentVersion: 9 },
      },
    ]);
  });

  it.each([
    ["sin versión", (d: Json) => delete d.schemaVersion],
    ["versión cero", (d: Json) => (d.schemaVersion = 0)],
    ["versión en texto", (d: Json) => (d.schemaVersion = "1")],
  ])("%s: missing_version", (_name, change) => {
    expect(pathAndReason(page(change))).toEqual([["/schemaVersion", "missing_version"]]);
  });

  it("lo que no es objeto", () => {
    expect(pathAndReason([])).toEqual([["", "not_an_object"]]);
  });
});

describe("tamaño y forma del JSON", () => {
  it("un documento demasiado grande", () => {
    const doc = page((d) => (d.description = "x".repeat(PAGE_MAX_BYTES)));
    expect(problems(doc)).toEqual([
      { path: "", reason: "document_too_large", params: { maximum: PAGE_MAX_BYTES } },
    ]);
  });

  // Outside `options`, which has its own (shorter) cap: a key the schema does not know.
  it("un documento que anida demasiado se corta en la profundidad máxima", () => {
    const found = problems(page((d) => (widget(d, 0).extra = nest(PAGE_MAX_DEPTH + 5))));
    expect(found.map((p) => [p.path.split("/").length - 1, p.reason, p.params])).toEqual([
      [3, "unknown_key", {}],
      [PAGE_MAX_DEPTH, "too_deep", { maximum: PAGE_MAX_DEPTH }],
    ]);
  });

  it("un objeto con un ciclo no es JSON", () => {
    const doc = page();
    obj(widget(doc, 0).options).yo = doc;
    expect(pathAndReason(doc)).toEqual([["", "not_json"]]);
  });
});

describe("sin código ni SQL", () => {
  const SQL = "x'; DROP TABLE ventas; --";
  it.each<[string, (d: Json) => void, string]>([
    ["título", (d) => (d.title = SQL), "/title"],
    ["descripción", (d) => (d.description = SQL), "/description"],
    [
      "etiqueta de variable",
      (d) => (obj(obj(d.variables).periodo).label = SQL),
      "/variables/periodo/label",
    ],
    ["título de widget", (d) => (widget(d, 2).title = SQL), "/widgets/2/title"],
    [
      "opción anidada",
      (d) => (widget(d, 3).options = { series: [{ formatter: "(v) => v * 2" }] }),
      "/widgets/3/options/series/0/formatter",
    ],
    [
      "valor de parámetro",
      (d) => (obj(data(d, 0).params).tienda = { kind: "value", value: SQL }),
      "/widgets/0/data/params/tienda/value",
    ],
    [
      "nombre de campo",
      (d) => (data(d, 3).slots = { axis: ["fecha"], values: ["1; DELETE FROM ventas"] }),
      "/widgets/3/data/slots/values/0",
    ],
    [
      "clave que el esquema no conoce",
      (d) => (data(d, 1).query = "select * from ventas"),
      "/widgets/1/data/query",
    ],
  ])("en %s se avisa con su ruta", (_name, change, path) => {
    expect(scanForCode(page(change)).map((p) => [p.path, p.reason])).toEqual([
      [path, "code_not_allowed"],
    ]);
  });

  describe("el detector avisa y no rechaza", () => {
    it("una página con SQL en un título valida, y el aviso lleva la ruta y el tipo", () => {
      const result = validatePage(
        page((d) => (widget(d, 1).title = "SELECT tienda, SUM(venta) FROM ventas GROUP BY tienda")),
      );
      expect(result.ok && result.warnings).toEqual([
        { path: "/widgets/1/title", reason: "code_not_allowed", params: { kind: "sql" } },
      ]);
    });

    it("una página sin textos con forma de código no trae avisos", () => {
      const result = validatePage(page());
      expect(result.ok && result.warnings).toEqual([]);
    });

    // Ordinary texts the detector marks. None may prevent saving a page.
    it.each([
      "Ventas => Margen (%)",
      "Ventas (netas) => Margen",
      "<Todas las tiendas>",
      "Ventas <mes anterior> contra <mes actual>",
      "Evaluación: eval (desempeño) por área",
      "JavaScript: uso por equipo",
      "See the document. Write your comments below.",
      "Close the window. Open the report.",
      "Select a store from above",
      "Select a store from the list where sales fell",
      "Import sales from 'Q3' sheet",
      "Create user account (admin)",
    ])("el título «%s» no rechaza la página", (text) => {
      expect(codeKindOf(text)).not.toBe(null);
      expect(validatePage(page((d) => (d.title = text))).ok).toBe(true);
    });

    it("un valor que tiene que igualar un dato no se puede reescribir, y vale", () => {
      const doc = page((d) => {
        obj(d.variables).categoria = { type: "choice", default: "<Sin categoría>" };
        obj(data(d, 0).params).categoria = { kind: "value", value: "Fetch (dog toy)" };
      });
      expect(validatePage(doc).ok).toBe(true);
    });
  });

  it.each<[string, string]>([
    ["SELECT tienda, SUM(venta) FROM ventas GROUP BY tienda", "sql"],
    ["select * from ventas", "sql"],
    ["SELECT venta FROM ventas", "sql"],
    ["select v.monto from public.ventas v where v.monto > 0", "sql"],
    ["x'; DROP TABLE ventas; --", "sql"],
    ["DELETE FROM ventas WHERE 1=1", "sql"],
    ["UPDATE ventas SET monto = 0", "sql"],
    ["INSERT INTO ventas VALUES (1)", "sql"],
    ["insert into ventas (monto) values (1)", "sql"],
    ["CREATE TABLE copia AS SELECT 1", "sql"],
    ["ALTER TABLE ventas ADD COLUMN x int", "sql"],
    ["GRANT SELECT ON ventas TO todos", "sql"],
    ["WITH t AS (SELECT 1) SELECT * FROM t", "sql"],
    ["1 UNION SELECT clave", "sql"],
    ["function f(v) { return v }", "script"],
    ["(v) => v * 2", "script"],
    ["v => v.toFixed(2)", "script"],
    ["eval('1')", "script"],
    ["fetch('/api')", "script"],
    ["import('modulo')", "script"],
    ["document.cookie", "script"],
    ["Total: $" + "{total}", "script"],
    ["javascript:alert(1)", "script"],
    ["<script>alert(1)</script>", "markup"],
    ['<img src=x onerror="alert(1)">', "markup"],
    ["Venta <b>neta</b>", "markup"],
  ])("%s es %s", (text, kind) => {
    expect(codeKindOf(text)).toBe(kind);
  });

  // Without collapsing the spaces, "function" followed by 5,000 spaces took 22 s: without the fix,
  // these tests fall by the runner's deadline.
  it.each([
    ["select", "select".padEnd(19_996)],
    ["import", "import".padEnd(19_996)],
    ["function", "function".padEnd(19_996)],
    ["select con tabs y saltos", "select \t\n ".repeat(1_999)],
  ])("una tira larga de espacios tras «%s» se revisa sin volver atrás", (_name, text) => {
    expect(codeKindOf(text)).toBe(null);
  });

  it("el SQL con muchos espacios se sigue viendo", () => {
    expect(codeKindOf("SELECT   *\n\n\t  FROM      ventas")).toBe("sql");
  });

  it.each([
    "Select a store from the list",
    "Selecciona una tienda de la lista",
    "Venta neta por tienda, últimos 7 días",
    "Update the filters to see more",
    "Delete the filters and start again",
    "Create a new page for each region",
    "Drop the old view? No, keep it",
    "With the new stores, sales grew",
    "Ventas => Margen",
    "Margen < 5 % y > 2 %",
    "Ver documento.pdf en la carpeta",
    "Precio en $ y en unidades",
    "Grant all access on weekends to staff",
    "Truncate long names",
    "Las metas del trimestre se revisan el primer lunes de cada mes.",
  ])("la prosa «%s» pasa", (text) => {
    expect(codeKindOf(text)).toBe(null);
  });
});

/**
 * The reserve of the approved summary (ADR 0151, «Changes after the review (reservation)»): what
 * the first two batches ask and v1 has to leave nameable. Each has here its valid document; the
 * invalid ones, with their path and reason, are in `CASES`.
 */
describe("la reserva: lo que la v1 deja nombrar", () => {
  const valid = (change: (d: Json) => void) => {
    const result = validatePage(page(change));
    expect(result.ok ? [] : result.problems).toEqual([]);
  };

  it("1. una tabla con su fila de totales, con un promedio que no se suma", () => {
    valid((d) => {
      const totalsShape = {
        filters: [{ field: "canal", op: "eq", value: { kind: "value", value: "tienda" } }],
        measures: [
          { name: "venta_neta", agg: "sum", field: "venta_neta" },
          { name: "ticket", agg: "avg", field: "ticket" },
        ],
      };
      shape(d, 1).filters = totalsShape.filters;
      shape(d, 1).measures = totalsShape.measures;
      data(d, 1).slots = { rows: ["tienda"], values: ["venta_neta", "ticket"] };
      data(d, 1).extra = {
        totals: { shape: totalsShape, slots: { values: ["venta_neta", "ticket"] } },
      };
    });
  });

  it("1. una tarjeta con su minigráfico, cada uno con su forma y su comparación", () => {
    valid((d) => {
      data(d, 0).extra = {
        trend: {
          shape: {
            groupBy: ["fecha"],
            measures: [{ name: "venta_neta", agg: "sum", field: "venta_neta" }],
            sort: [{ field: "fecha", direction: "asc" }],
          },
          slots: { axis: ["fecha"], values: ["venta_neta"] },
          compare: { against: { kind: "previous_year" }, rangeParam: "rango" },
        },
      };
    });
  });

  it("2. contar filas sin nombrar una columna, también en un calculado", () => {
    valid((d) => {
      shape(d, 1).measures = [
        { name: "venta_neta", agg: "sum", field: "venta_neta" },
        { name: "tickets", agg: "count_rows" },
      ];
      shape(d, 1).calculated = [
        { name: "por_ticket", op: "ratio", numerator: "venta_neta", denominator: "tickets" },
      ];
      data(d, 1).slots = { rows: ["tienda"], values: ["tickets", "por_ticket"] };
    });
  });

  it("3. el selector de métrica: una variable de campo en una ranura y en el orden", () => {
    valid((d) => {
      withMetric(d);
      data(d, 1).slots = { rows: ["tienda"], values: [metric] };
      shape(d, 1).sort = [{ field: metric, direction: "desc" }];
    });
  });

  it("3. sin groupBy ni measures los candidatos quedan para el guardado", () => {
    valid((d) => {
      withMetric(d);
      data(d, 3).shape = { calculated: [{ name: "acum", op: "cumulative", field: "venta" }] };
      data(d, 3).slots = { axis: ["fecha"], values: [metric] };
    });
  });

  it("4. el punto elegido pasa a otra página y escribe una variable", () => {
    valid((d) => {
      obj(d.variables).tienda = { type: "choice", default: null };
      widget(d, 1).interactions = [
        {
          on: "select",
          action: "set_variable",
          variable: "tienda",
          from: { kind: "point", field: "tienda" },
        },
        {
          on: "open",
          action: "open_page",
          page: otherPage,
          pass: {
            tienda: { kind: "point", field: "tienda" },
            venta: { kind: "point", field: "venta_neta" },
            periodo: { kind: "variable", name: "periodo" },
          },
        },
      ];
    });
  });

  it("5. options con el tope justo de niveles, con objetos y listas", () => {
    valid((d) => {
      widget(d, 3).options = { a: nest(PAGE_OPTIONS_MAX_DEPTH - 1) };
      // options, layers, capa, encoding, y, axis, format: seven levels, one of them a list.
      widget(d, 4).options = {
        layers: [{ encoding: { y: { axis: { format: { style: "currency" } } } } }],
      };
    });
  });

  it("5. una lista de más en el borde de options es el mismo too_deep", () => {
    const doc = page((d) => (widget(d, 3).options = { a: nest(PAGE_OPTIONS_MAX_DEPTH - 1) }));
    // At the bottom (level 16), instead of the text, a list: level 17.
    let node = obj(obj(widget(doc, 3).options).a);
    for (let i = 0; i < PAGE_OPTIONS_MAX_DEPTH - 2; i += 1) node = obj(node.a);
    node.a = ["x"];
    expect(problems(doc)).toEqual([
      {
        path: `/widgets/3/options${"/a".repeat(PAGE_OPTIONS_MAX_DEPTH)}`,
        reason: "too_deep",
        params: { maximum: PAGE_OPTIONS_MAX_DEPTH },
      },
    ]);
  });

  describe("6. dos widgets en la misma caja con visibilidad opuesta", () => {
    /** w3 in w2's desktop box, each with its conditions. */
    const sameBox = (d: Json, second: unknown[], third: unknown[]) => {
      obj(d.variables).tienda = { type: "choice", default: null };
      obj(d.variables).marcas = { type: "list", itemType: "text", default: null };
      obj(d.variables).canal = { type: "choice", default: null };
      obj(widget(d, 2).layout).desktop = { ...box(d, 1, "desktop") };
      widget(d, 1).visibleWhen = second;
      widget(d, 2).visibleWhen = third;
    };
    const set = (name: string) => ({ kind: "variable_set", name });
    const empty = (name: string) => ({ kind: "variable_empty", name });
    const isIn = (name: string, values: unknown[]) => ({ kind: "variable_in", name, values });
    const notIn = (name: string, values: unknown[]) => ({ kind: "variable_not_in", name, values });
    const group = { kind: "group", groups: ["0195f3a0-7c1e-7a13-b5f6-0718293a4b5c"] };

    it.each<[string, unknown[], unknown[]]>([
      ["con valor y vacía", [set("tienda")], [empty("tienda")]],
      [
        "vacía y con valor, en otro orden y con otras condiciones",
        [empty("tienda"), group],
        [set("canal"), set("tienda")],
      ],
      ["en una lista y vacía", [isIn("tienda", ["a"])], [empty("tienda")]],
      [
        "en una lista y fuera de otra que la contiene",
        [isIn("tienda", ["a", "b"])],
        [notIn("tienda", ["c", "b", "a"])],
      ],
      [
        "en una lista y fuera de ella, con una variable de lista",
        [isIn("marcas", ["a"])],
        [notIn("marcas", ["a"])],
      ],
      [
        "en dos listas sin valores en común",
        [isIn("tienda", ["a", 1])],
        [isIn("tienda", ["b", "1", true])],
      ],
      [
        "dos condiciones de uno dejan un valor que el otro no admite",
        [isIn("tienda", ["a", "b"]), isIn("tienda", ["b", "c"])],
        [isIn("tienda", ["a", "c"])],
      ],
      [
        "en una lista que cubren, juntas, dos listas de fuera",
        [isIn("marcas", ["a", "b"])],
        [notIn("marcas", ["a"]), notIn("marcas", ["b"])],
      ],
    ])("%s: no se cruzan", (_name, second, third) => {
      expect(validatePage(page((d) => sameBox(d, second, third))).ok).toBe(true);
    });

    // What is not known without evaluating is treated as if they could be seen together.
    it.each<[string, unknown[], unknown[]]>([
      [
        "dos listas con un valor en común",
        [isIn("tienda", ["a", "b"])],
        [isIn("tienda", ["b", "c"])],
      ],
      [
        "una variable de lista en dos listas distintas",
        [isIn("marcas", ["a"])],
        [isIn("marcas", ["b"])],
      ],
      ["null en la lista, contra vacía", [isIn("tienda", [null])], [empty("tienda")]],
      ["texto vacío en la lista, contra vacía", [isIn("tienda", [""])], [empty("tienda")]],
      ["variables distintas", [set("tienda")], [empty("canal")]],
      ["grupos", [group], [{ kind: "group", groups: ["0195f3a0-7c1e-7a14-86a7-18293a4b5c6d"] }]],
      ["fuera de dos listas", [notIn("tienda", ["a"])], [notIn("tienda", ["b"])]],
      ["solo uno tiene condiciones", [set("tienda")], []],
    ])("%s: se cruzan", (_name, second, third) => {
      const doc = page((d) => {
        sameBox(d, second, third);
        if (third.length === 0) delete widget(d, 2).visibleWhen;
      });
      expect(problems(doc)).toEqual([
        {
          path: "/widgets/2/layout/desktop",
          reason: "overlap",
          params: { widget: "w2", breakpoint: "desktop" },
        },
      ]);
    });

    it("el primer cruce es opuesto y el segundo no: se dice el segundo", () => {
      const doc = page((d) => {
        sameBox(d, [isIn("tienda", ["a"])], [isIn("tienda", ["b", "c"])]);
        obj(widget(d, 3).layout).desktop = { ...box(d, 1, "desktop") };
        widget(d, 3).visibleWhen = [isIn("tienda", ["b"])];
      });
      expect(problems(doc)).toEqual([
        {
          path: "/widgets/3/layout/desktop",
          reason: "overlap",
          params: { widget: "w3", breakpoint: "desktop" },
        },
      ]);
    });
  });
});

describe("menores del informe de la revisión", () => {
  it("K10: una fecha de un año menor que 100 existe", () => {
    const doc = page((d) => {
      obj(d.variables).corte = { type: "date", default: { kind: "fixed", value: "0099-01-01" } };
      obj(obj(d.variables).periodo).default = {
        kind: "fixed",
        from: "0004-02-29",
        to: "0099-12-31",
      };
    });
    expect(validatePage(doc).ok).toBe(true);
  });

  it.each([
    ["el 29 de febrero de un año que no es bisiesto", "0100-02-29"],
    ["un mes 13", "2026-13-01"],
    ["un día 0", "2026-01-00"],
  ])("K10: %s no existe", (_name, value) => {
    const doc = page((d) => {
      obj(d.variables).corte = { type: "date", default: { kind: "fixed", value } };
    });
    expect(pathAndReason(doc)).toEqual([["/variables/corte/default/value", "invalid_date"]]);
  });

  it("K6b: los atributos de una etiqueta se miran hasta 400 caracteres", () => {
    expect(codeKindOf(`<img ${"a".repeat(400)}>`)).toBe("markup");
    expect(codeKindOf(`<img ${"a".repeat(401)}>`)).toBe(null);
  });
});

describe("las opciones se revisan igual que el esquema", () => {
  // `optionProblems` checks by hand, for cost, the same as what the `options` schema says. Value by
  // value, both accept and reject the same.
  const schema = pageWidgetSchema.shape.options;
  const long = (n: number) => "x".repeat(n);
  const list = (n: number) => Array.from({ length: n }, () => 1);
  const chain = (levels: number): unknown => {
    let node: unknown = 1;
    for (let i = 0; i < levels; i += 1) node = [node];
    return node;
  };
  const bare = Object.create(null) as Record<string, unknown>;
  bare.a = 1;
  // Each value goes in `options.v`: `options` is the first level.
  it.each<[string, unknown, boolean]>([
    ["texto", "x", true],
    ["texto en el tope", long(PAGE_OPTION_TEXT_MAX), true],
    ["texto largo", long(PAGE_OPTION_TEXT_MAX + 1), false],
    ["números", [0, -1.5, 1e308, -0], true],
    ["Infinity", Number.POSITIVE_INFINITY, false],
    ["NaN", Number.NaN, false],
    ["booleanos y null", [true, false, null], true],
    ["lista y objeto vacíos", [[], {}], true],
    ["lista en el tope", list(PAGE_OPTION_LIST_MAX), true],
    ["lista larga", list(PAGE_OPTION_LIST_MAX + 1), false],
    ["lista larga adentro", { a: [list(PAGE_OPTION_LIST_MAX + 1)] }, false],
    ["niveles en el tope", nest(PAGE_OPTIONS_MAX_DEPTH - 1), true],
    ["un nivel de más", nest(PAGE_OPTIONS_MAX_DEPTH), false],
    ["listas en el tope", chain(PAGE_OPTIONS_MAX_DEPTH - 1), true],
    ["una lista de más", chain(PAGE_OPTIONS_MAX_DEPTH), false],
    ["claves válidas", { aB_9: 1, [`a${long(63)}`]: 2, constructor: { prototype: 1 } }, true],
    ["clave que empieza con número", { "9a": 1 }, false],
    ["clave con guion", { "a-b": 1 }, false],
    ["clave vacía", { "": 1 }, false],
    ["clave larga", { [`a${long(64)}`]: 1 }, false],
    ["clave mala adentro", [{ a: { "b c": 1 } }], false],
    ["objeto sin prototipo", bare, true],
    ["fecha", new Date(0), false],
    ["mapa", new Map(), false],
    ["función", () => 1, false],
    ["indefinido", undefined, false],
  ])("%s", (_name, value, valid) => {
    const options = { v: value };
    const byHand = optionProblems({ widgets: [{ options }] });
    expect(schema.safeParse(options).success).toBe(valid);
    expect(!byHand.rejected.has(0)).toBe(valid);
    // What is set aside says why: `validatePage` never returns emptied options.
    expect(byHand.problems.length > 0).toBe(!valid);
  });

  it("__proto__: el esquema lo descarta sin avisar, y aquí se dice, como en scanDocument", () => {
    const options = JSON.parse('{"v":{"a":{"__proto__":1}}}');
    expect(schema.safeParse(options).success).toBe(true);
    expect(optionProblems({ widgets: [{ options }] }).problems).toEqual([
      { path: "/widgets/0/options/v/a/__proto__", reason: "unknown_key", params: {} },
    ]);
  });

  // 125,000 objects with an invalid key fit in 1 MiB. Before, Zod gathered one problem for each and
  // `push(...list)` passed the argument cap: validation failed with RangeError.
  it("125.000 claves inválidas no hacen caer la validación y paran en el tope", () => {
    const rows = Array.from({ length: 250 }, () => Array.from({ length: 500 }, () => ({ "1": 1 })));
    const found = problems(page((d) => (widget(d, 0).options = { t: rows })));
    expect(found).toHaveLength(MAX_DOCUMENT_PROBLEMS + 1);
    expect(found[0]).toEqual({
      path: "/widgets/0/options/t/0/0/1",
      reason: "bad_name",
      params: { pattern: "^[a-zA-Z][a-zA-Z0-9_]{0,63}$" },
    });
    expect(found.at(-1)?.reason).toBe("too_many_problems");
  });

  it("las opciones que no pasan no esconden los problemas del resto", () => {
    const doc = page((d) => {
      widget(d, 0).options = { "9": 1 };
      d.title = "";
    });
    expect(pathAndReason(doc)).toEqual([
      ["/title", "too_short"],
      ["/widgets/0/options/9", "bad_name"],
    ]);
  });
});

describe("muchos problemas en una sola parte no hacen caer la validación", () => {
  // Zod adds each part's problems with `push(...list)`: with more than some 125,000 in a single
  // part it threw RangeError. Maps have no cap in the schema, and the default list of a variable
  // did not have one: both are bounded before the schema looks inside.
  const many = <T>(n: number, value: T): T[] => Array.from({ length: n }, () => value);

  it("un widget con 9.000 ranuras de 50 campos malos dice el tope de ranuras", () => {
    const doc = page((d) => {
      data(d, 1).slots = Object.fromEntries(
        Array.from({ length: 9000 }, (_, i) => [`s${i}`, many(50, 1)]),
      );
    });
    expect(problems(doc)).toEqual([
      { path: "/widgets/1/data/slots", reason: "too_many", params: { maximum: 20 } },
    ]);
  });

  it("una lista por defecto con 340.000 elementos malos dice el tope de la lista", () => {
    const doc = page((d) => {
      obj(d.variables).marcas = { type: "list", itemType: "text", default: many(340_000, []) };
    });
    expect(problems(doc)).toEqual([
      {
        path: "/variables/marcas/default",
        reason: "too_many",
        params: { maximum: 100, inclusive: true },
      },
    ]);
  });

  it("la lista por defecto admite 100 elementos y no 101", () => {
    const withDefault = (n: number) =>
      page((d) => {
        obj(d.variables).marcas = { type: "list", itemType: "number", default: many(n, 1) };
      });
    expect(validatePage(withDefault(100)).ok).toBe(true);
    expect(pathAndReason(withDefault(101))).toEqual([["/variables/marcas/default", "too_many"]]);
  });

  const bad = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 1]));
  it.each<[string, (d: Json) => void, string, number]>([
    ["datasets", (d) => (d.datasets = bad(51)), "/datasets", 50],
    ["variables", (d) => (d.variables = bad(51)), "/variables", 50],
    ["parámetros", (d) => (data(d, 1).params = bad(51)), "/widgets/1/data/params", 50],
    ["formas adicionales", (d) => (data(d, 1).extra = bad(11)), "/widgets/1/data/extra", 10],
    [
      "ranuras de una forma adicional",
      (d) => (data(d, 1).extra = { totals: { shape: {}, slots: bad(21) } }),
      "/widgets/1/data/extra/totals/slots",
      20,
    ],
    [
      "valores de pass",
      (d) =>
        (widget(d, 1).interactions = [
          { on: "select", action: "open_page", page: otherPage, pass: bad(51) },
        ]),
      "/widgets/1/interactions/0/pass",
      50,
    ],
  ])(
    "un mapa de %s con valores malos y sobre su tope se dice sin mirar adentro, y lo demás también",
    (_name, change, path, maximum) => {
      const doc = page((d) => {
        change(d);
        d.title = "";
      });
      // The cross rules wait: with the empty map they would invent problems (a missing dataset).
      expect(problems(doc)).toEqual([
        { path: "/title", reason: "too_short", params: { minimum: 1, inclusive: true } },
        { path, reason: "too_many", params: { maximum } },
      ]);
    },
  );
});
