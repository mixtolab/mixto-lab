/**
 * The references of a page (ADR 0159), each with its exact path and reason. The database does not
 * take part: the facts are written by hand.
 */
import { type DatasetDefinition, type Page, plainColumn, uuidv7, validatePage } from "@mixto/core";
import { dataModelLosses, emptyDataModel, validateDataModel } from "@mixto/core/data-model";
import { widget as kpiCard } from "@mixto/widget-kpi-card";
import { createWidgetRegistry, validatePageWidgets } from "@mixto/widgets";
import { mockRegistry } from "@mixto/widgets/testing";
import { describe, expect, it } from "vitest";
import { checkPageReferences, type PageFacts } from "./page-references";

const DATASET = uuidv7();
const GROUP = uuidv7();
const TARGET = uuidv7();
const registry = mockRegistry();

const definition: DatasetDefinition = {
  parameters: [
    {
      name: "tienda",
      label: null,
      required: true,
      type: "text",
      default: null,
      validation: { minLength: null, maxLength: null },
    },
    {
      name: "rango",
      label: null,
      required: false,
      type: "date_range",
      default: null,
      validation: { maxDays: null },
      column: null,
    },
  ],
  columns: [
    plainColumn("venta", "decimal"),
    plainColumn("tienda", "text"),
    plainColumn("fecha", "date"),
    plainColumn("doble", "integer"),
    plainColumn("doble", "integer"),
  ],
  references: [],
  summaryOf: null,
};

const facts = (published: DatasetDefinition | null = definition): PageFacts => ({
  datasets: new Map([[DATASET, { published }]]),
  groups: new Set([GROUP]),
  pages: new Map([[TARGET, { variables: new Set(["periodo"]) }]]),
  comparisonRules: new Map(),
  models: new Map(),
  settings: { locale: "es", timezone: "UTC", currency: "XTS" },
});

type Widget = Record<string, unknown>;
const box = { x: 0, y: 0, w: 12, h: 2 };

function kpi(data: Record<string, unknown> = {}, more: Widget = {}): Widget {
  return {
    id: "w1",
    type: "kpi-card",
    typeVersion: 1,
    layout: { phone: box, tablet: box, desktop: box },
    options: { format: "currency" },
    data: {
      dataset: "ventas",
      params: { tienda: { kind: "value", value: "centro" } },
      shape: { measures: [{ name: "total", agg: "sum", field: "venta" }] },
      slots: { value: ["total"] },
      ...data,
    },
    ...more,
  };
}

function pageOf(widget: Widget, dataset = DATASET): Page {
  const result = validatePage({
    schemaVersion: 1,
    title: "Ventas",
    datasets: { ventas: { id: dataset } },
    variables: {},
    widgets: [widget],
  });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.page;
}

const found = (widget: Widget, using = facts(), dataset = DATASET) =>
  checkPageReferences(pageOf(widget, dataset), using, registry).map((p) => `${p.reason} ${p.path}`);

describe("las referencias de una página", () => {
  it("una página con todo en su lugar no tiene problemas", () => {
    const widget = kpi(
      { compare: { against: { kind: "previous_period" }, rangeParam: "rango" } },
      {
        visibleWhen: [{ kind: "group", groups: [GROUP] }],
        interactions: [
          {
            on: "open",
            action: "open_page",
            page: TARGET,
            pass: { periodo: { kind: "value", value: 1 } },
          },
        ],
      },
    );
    expect(found(widget)).toEqual([]);
  });

  it("un dataset que no existe o sin publicar", () => {
    expect(found(kpi(), facts(), uuidv7())).toEqual(["dataset_not_found /datasets/ventas/id"]);
    expect(found(kpi(), facts(null))).toEqual(["dataset_not_published /datasets/ventas/id"]);
  });

  it("a widget that asks its model for what no longer arrives says what and for which column", () => {
    const MODEL = uuidv7();
    const checked = validateDataModel({
      schemaVersion: 2,
      ...emptyDataModel(),
      tables: { readings: { datasetId: DATASET, kind: "rows", params: { tienda: "a" } } },
      dimensions: { place: { table: "readings", column: "tienda", label: "Place" } },
      measures: {
        total: {
          table: "readings",
          value: { kind: "aggregate", agg: "sum", column: "gone" },
          label: "Total",
        },
        rest: { table: "readings", value: { kind: "aggregate", agg: "sum", column: "venta" } },
      },
    });
    if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
    const { model } = checked;
    const asking = (measure: string) => {
      const page = validatePage({
        schemaVersion: 2,
        title: "Readings",
        datasets: {},
        models: { net: { id: MODEL } },
        variables: {},
        widgets: [
          {
            id: "w1",
            type: "table",
            typeVersion: 1,
            layout: { phone: box, tablet: box, desktop: box },
            options: {},
            modelData: {
              model: "net",
              measures: [measure],
              by: [{ dimension: "place" }],
              slots: { rows: ["place"], values: [measure] },
            },
          },
        ],
      });
      if (!page.ok) throw new Error(JSON.stringify(page.problems));
      const losses = dataModelLosses(model, new Map([[DATASET, definition]]));
      const using = { ...facts(), models: new Map([[MODEL, { published: model, losses }]]) };
      return checkPageReferences(page.page, using, registry).map(({ reason, params, path }) => ({
        reason,
        params,
        path,
      }));
    };
    expect(asking("total")).toEqual([
      {
        reason: "model_field_lost",
        params: { name: "Total", column: "gone" },
        path: "/widgets/0/modelData",
      },
    ]);
    expect(asking("rest")).toEqual([]);
  });

  it("columnas de entrada: filtro, agrupación y medida", () => {
    const widget = kpi({
      shape: {
        filters: [{ field: "no_a", op: "is_null" }],
        groupBy: ["no_b"],
        measures: [{ name: "total", agg: "sum", field: "no_c" }],
      },
    });
    expect(found(widget)).toEqual([
      "unknown_column /widgets/0/data/shape/filters/0/field",
      "unknown_column /widgets/0/data/shape/groupBy/0",
      "unknown_column /widgets/0/data/shape/measures/0/field",
    ]);
  });

  it("sin agrupar ni medir, las ranuras, el orden, los calculados, el punto y las opciones leen columnas", () => {
    const widget = kpi(
      {
        shape: {
          calculated: [
            { name: "acumulada", op: "cumulative", field: "venta" },
            { name: "otra", op: "ratio", numerator: "acumulada", denominator: "no_den" },
          ],
          sort: [{ field: "no_orden", direction: "asc" }],
        },
        slots: { value: ["no_ranura"] },
      },
      {
        interactions: [
          {
            on: "open",
            action: "open_page",
            page: TARGET,
            pass: { periodo: { kind: "point", field: "no_punto" } },
          },
        ],
        options: { format: "currency", extra: { kind: "field", field: "no_opcion" } },
      },
    );
    expect(found(widget)).toEqual([
      "unknown_column /widgets/0/data/shape/calculated/1/denominator",
      "unknown_column /widgets/0/data/shape/sort/0/field",
      "unknown_column /widgets/0/data/slots/value/0",
      // The card's `open` event brings no point; the widget contract says that.
      "unknown_column /widgets/0/interactions/0/pass/periodo/field",
      "unknown_column /widgets/0/options/extra/field",
    ]);
  });

  it("encuentra en `options` las mismas referencias a campos que el contrato de widget", () => {
    // The rule lives in two places: with the known shape `@mixto/widgets` applies it; without
    // knowing it, this check. Both have to see the same places.
    const options = {
      format: "currency",
      a: { kind: "field", field: "no_a" },
      b: [{ c: { kind: "field", field: "no_b" } }],
      d: { kind: "field", field: "no_d", otra: 1 },
      e: { kind: "field", field: 3 },
      f: { kind: "variable", name: "x" },
    };
    const paths = (list: readonly { path: string }[]) =>
      list.map((p) => p.path).filter((p) => p.includes("/options/"));
    const widgets = validatePageWidgets(
      {
        schemaVersion: 1,
        title: "Ventas",
        datasets: { ventas: { id: DATASET } },
        variables: {},
        widgets: [kpi({}, { options })],
      },
      registry,
    );
    const known = widgets.ok ? [] : widgets.problems.filter((p) => p.reason === "unknown_field");
    const unknown = checkPageReferences(
      pageOf(kpi({ shape: {}, slots: { value: ["venta"] } }, { options })),
      facts(),
      registry,
    );
    expect(paths(known)).toEqual(["/widgets/0/options/a/field", "/widgets/0/options/b/0/c/field"]);
    expect(paths(unknown)).toEqual(paths(known));
  });

  it("una forma adicional se revisa igual que la principal", () => {
    const widget = kpi({ extra: { trend: { shape: {}, slots: { values: ["no_extra"] } } } });
    expect(found(widget)).toEqual(["unknown_column /widgets/0/data/extra/trend/slots/values/0"]);
  });

  it("parámetros: el que no existe, el obligatorio que falta y el rango que no lo es", () => {
    const widget = kpi({
      params: { nada: { kind: "value", value: 1 } },
      compare: { against: { kind: "previous_period" }, rangeParam: "tienda" },
    });
    expect(found(widget)).toEqual([
      "unknown_parameter /widgets/0/data/params/nada",
      "missing_parameter /widgets/0/data/params/tienda",
      "wrong_parameter_type /widgets/0/data/compare/rangeParam",
    ]);
  });

  it("una columna repetida no se adivina, y un dataset sin columnas medidas no pasa callado", () => {
    const widget = kpi({ shape: { measures: [{ name: "total", agg: "sum", field: "doble" }] } });
    expect(found(widget)).toEqual(["ambiguous_column /widgets/0/data/shape/measures/0/field"]);
    expect(found(kpi(), facts({ ...definition, columns: [] }))).toEqual([
      "dataset_not_measured /widgets/0/data/dataset",
    ]);
  });

  it("la ranura pide un tipo de columna: el máximo de un texto no es un número", () => {
    const widget = kpi({ shape: { measures: [{ name: "total", agg: "max", field: "tienda" }] } });
    const [problem] = checkPageReferences(pageOf(widget), facts(), registry);
    expect(problem).toMatchObject({
      reason: "wrong_column_type",
      path: "/widgets/0/data/slots/value/0",
      params: { name: "total", actual: "text" },
    });
    // Counting a text is indeed a number.
    expect(
      found(kpi({ shape: { measures: [{ name: "total", agg: "count", field: "tienda" }] } })),
    ).toEqual([]);
  });

  it("grupo, página, variable de la página de destino y regla de comparación", () => {
    const widget = kpi(
      { compare: { against: { kind: "rule", name: "semana_comercial" } } },
      {
        visibleWhen: [{ kind: "group", groups: [uuidv7()] }],
        interactions: [
          { on: "open", action: "open_page", page: uuidv7(), pass: {} },
          {
            on: "open",
            action: "open_page",
            page: TARGET,
            pass: { ajena: { kind: "value", value: 1 } },
          },
        ],
      },
    );
    expect(found(widget)).toEqual([
      "unknown_group /widgets/0/visibleWhen/0/groups/0",
      "unknown_page /widgets/0/interactions/0/page",
      "unknown_target_variable /widgets/0/interactions/1/pass/ajena",
      "unknown_comparison_rule /widgets/0/data/compare/against/name",
    ]);
  });

  const CALENDAR = uuidv7();
  const calendarColumns = [plainColumn("dia", "date"), plainColumn("contra", "date")];
  /** The facts with a calendar rule and, if given, what is known of its dataset. */
  const withCalendar = (published?: DatasetDefinition | null): PageFacts => {
    const base = facts();
    return {
      ...base,
      datasets: new Map([
        ...base.datasets,
        ...(published === undefined ? [] : ([[CALENDAR, { published }]] as const)),
      ]),
      comparisonRules: new Map([
        [
          "semana_comercial",
          {
            alignment: {
              kind: "calendar",
              datasetId: CALENDAR,
              dateColumn: "dia",
              compareColumn: "contra",
            },
          },
        ],
      ]),
    };
  };
  const comparing = kpi({
    compare: { against: { kind: "rule", name: "semana_comercial" }, rangeParam: "rango" },
  });
  const calendarProblems = (published?: DatasetDefinition | null) =>
    checkPageReferences(pageOf(comparing), withCalendar(published), registry).map(
      ({ reason, path, params }) => ({ reason, path, params }),
    );
  const broken = (params: Record<string, string>) => ({
    reason: "broken_comparison_calendar",
    path: "/widgets/0/data/compare/against/name",
    params: { name: "semana_comercial", ...params },
  });

  it("una regla con su calendario en orden no tiene problemas", () => {
    expect(calendarProblems({ ...definition, columns: calendarColumns })).toEqual([]);
  });

  it("un calendario que no existe, sin publicar o sin columnas medidas", () => {
    expect(calendarProblems()).toEqual([broken({ calendar: "calendar_not_found" })]);
    expect(calendarProblems(null)).toEqual([broken({ calendar: "calendar_not_published" })]);
    expect(calendarProblems({ ...definition, columns: [] })).toEqual([
      broken({ calendar: "calendar_not_measured" }),
    ]);
  });

  it("una columna del calendario que falta, está dos veces o no es una fecha", () => {
    const twice = [plainColumn("dia", "date"), ...calendarColumns];
    expect(calendarProblems({ ...definition, columns: twice })).toEqual([
      broken({ calendar: "calendar_column", column: "dia", problem: "ambiguous" }),
    ]);
    const wrong = [plainColumn("contra", "text")];
    expect(calendarProblems({ ...definition, columns: wrong })).toEqual([
      broken({ calendar: "calendar_column", column: "dia", problem: "unknown" }),
      broken({ calendar: "calendar_column", column: "contra", problem: "wrong_type" }),
    ]);
  });

  it("una regla en el valor por defecto de una variable se revisa igual", () => {
    const result = validatePage({
      schemaVersion: 1,
      title: "Ventas",
      datasets: { ventas: { id: DATASET } },
      variables: {
        contra: { type: "comparison", default: { kind: "rule", name: "semana_comercial" } },
      },
      widgets: [kpi()],
    });
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    const at = "/variables/contra/default/name";
    expect(
      checkPageReferences(result.page, facts(), registry).map((p) => `${p.reason} ${p.path}`),
    ).toEqual([`unknown_comparison_rule ${at}`]);
    expect(
      checkPageReferences(result.page, withCalendar(null), registry).map((p) => ({
        path: p.path,
        calendar: p.params.calendar,
      })),
    ).toEqual([{ path: at, calendar: "calendar_not_published" }]);
  });
});

describe("a value and its goal have to be in the same thing (ADR 0324)", () => {
  const money = (name: string, currency: string | null) => ({
    ...plainColumn(name, "decimal"),
    format: "currency" as const,
    currency,
  });
  const priced = (goal: string | null) =>
    facts({ ...definition, columns: [money("venta", "USD"), money("meta", goal)] });
  // The real card: the test one has no goal slot.
  const cards = createWidgetRegistry();
  cards.register(kpiCard, "catalog");
  const found = (widget: Widget, using: PageFacts) =>
    checkPageReferences(pageOf(widget), using, cards).map((p) => `${p.reason} ${p.path}`);
  const widget = kpi({
    shape: {
      measures: [
        { name: "total", agg: "sum", field: "venta" },
        { name: "objetivo", agg: "sum", field: "meta" },
      ],
    },
    slots: { value: ["total"], goal: ["objetivo"] },
  });

  it("a page with a goal in another currency is not published", () => {
    expect(found(widget, priced("EUR"))).toEqual([
      "goal_other_magnitude /widgets/0/data/slots/goal/0",
    ]);
  });

  it("the same currency, or the workspace's by not naming one, publishes", () => {
    expect(found(widget, priced("USD"))).toEqual([]);
    expect(
      found(widget, { ...priced(null), settings: { ...priced(null).settings, currency: "USD" } }),
    ).toEqual([]);
  });
});
