/**
 * What each control of a page filters (ADR 0325). The truth is in the widgets: a control filters a
 * widget when the widget's data reads the control's variable. Here that is read, and the changes
 * that connect or disconnect them are written as operations of ADR 0257, so that they can be
 * undone and are the same ones an agent sends.
 *
 * No widget type and no column is named: a control is whoever writes a variable on change, and what
 * it can do depends on the type of that variable.
 */
import {
  applyPageChange,
  type DatasetColumnType,
  type Page,
  type PageOperation,
  type PageVariableType,
  type PageVariableValue,
  pageDocument,
} from "@mixto/core";
import { isRecord, nameFrom } from "./document";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorParameter,
  EditorWidgetType,
} from "./model";
import { bringing, cutColumns, looseAt, modelOf, pruneColumns } from "./own-columns";
import { looksAtSets, periodAgainst, settledDays, settledSets } from "./sets-period";

export interface FilterCatalog {
  readonly datasets: readonly EditorDataset[];
  readonly models: readonly EditorModel[];
}

/** The column a control filters, by the alias of the dataset on the page. */
export interface FilterBinding {
  readonly dataset: string;
  readonly column: string;
}

export interface FilterControl {
  readonly id: string;
  readonly title: string | null;
  readonly widgetType: string;
  readonly variable: string;
  readonly variableType: PageVariableType;
  /**
   * `column`: it filters a column; `comparison`: what widgets are compared with; `set`: which set of a model
   * they look at (ADR 0430).
   */
  readonly kind: "column" | "comparison" | "set" | "other";
  /** What is saved in the control or, if not, what its own options come from. */
  readonly binding: FilterBinding | null;
  /** The binding is saved: widgets added afterwards are connected. */
  readonly declared: boolean;
  /** The id of the dataset of its binding. */
  readonly ownDataset: string | null;
  /** What type its column is, when whoever makes it knows it: that of its dataset, without it. */
  readonly columnType?: DatasetColumnType;
  /** A cut of a model: in the widgets of the same one it is called the same. */
  readonly sameIn?: { readonly model: string; readonly field: string };
}

export interface FilterChoice {
  readonly value: string;
  readonly label: string;
}

export interface FilterTarget {
  readonly id: string;
  readonly title: string | null;
  readonly widgetType: string;
  readonly on: boolean;
  /** It reads the variable some other way (a parameter of the dataset): it is not unticked here. */
  readonly locked: boolean;
  /** It is the same data: it is ticked on its own when one of the two is added. */
  readonly match: boolean;
  /** Which of its columns (or dimensions) can be filtered; empty: it cannot be ticked. */
  readonly choices: readonly FilterChoice[];
  /** The one it is filtered by, or the one proposed. */
  readonly column: string | null;
  /** The parameter of its dataset that the control fills, instead of a column. */
  readonly param: string | null;
}

const NUMBERS: readonly DatasetColumnType[] = ["integer", "decimal", "float"];
const DAYS: readonly DatasetColumnType[] = ["date", "datetime"];
const PERIOD_KINDS: readonly string[] = ["previous_period", "previous_year", "shift", "rule"];

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

const isPeriod = (type: unknown): boolean => type === "date" || type === "date_range";

/** Whether a variable of that type can be the value of a filter over a column of that type. */
export function filtersColumn(
  variable: Readonly<Record<string, unknown>>,
  column: DatasetColumnType,
): boolean {
  if (column === "json" || column === "binary") return false;
  switch (variable.type) {
    case "number":
      return NUMBERS.includes(column);
    case "boolean":
      return column === "boolean";
    case "date":
    case "date_range":
      return DAYS.includes(column);
    case "text":
    case "choice":
      return column !== "boolean";
    case "list":
      return variable.itemType === "number"
        ? NUMBERS.includes(column)
        : column !== "boolean" && !NUMBERS.includes(column);
    default:
      return false;
  }
}

/** The starting value of a variable created so that a parameter has something to be filled with. */
export function parameterDefault(parameter: EditorParameter): unknown {
  if (parameter.type === "date_range") {
    return { kind: "relative", preset: "last_days", days: 30, previous: false };
  }
  if (parameter.type === "date") return { kind: "relative", preset: "today" };
  return null;
}

const isText = (type: unknown) => type === "text" || type === "choice";

/** Whether the value of a variable can be the value of a parameter. */
function feeds(variable: Readonly<Record<string, unknown>>, parameter: EditorParameter): boolean {
  if (isText(variable.type)) return isText(parameter.type);
  if (variable.type !== parameter.type) return false;
  return parameter.type !== "list" || variable.itemType === (parameter.itemType ?? "text");
}

/**
 * The parameter of a dataset that a control fills: the one called like the column it filters or like
 * its variable. A period also fills the only period there is. In the control's own dataset, the only
 * parameter of its type too, unless it is called like another column.
 */
function drivenParameter(
  dataset: EditorDataset,
  control: FilterControl,
  variable: Readonly<Record<string, unknown>>,
): EditorParameter | undefined {
  const fitting = dataset.parameters.filter((p) => feeds(variable, p));
  const column = control.binding?.column;
  const named =
    fitting.find((p) => column !== undefined && p.column === column) ??
    fitting.find((p) => p.name === column) ??
    fitting.find((p) => nameFrom(p.name, "value") === control.variable);
  if (named || fitting.length !== 1) return named;
  const [only] = fitting;
  if (variable.type === "date_range" || variable.type === "date") return only;
  const own = control.ownDataset === dataset.id;
  return own && !dataset.columns.some((c) => c.name === only?.name) ? only : undefined;
}

const operator = (type: unknown) =>
  type === "list" ? "in" : type === "date_range" ? "between" : "eq";

/** Whether a node names the variable anywhere inside. */
export function reads(node: unknown, variable: string): boolean {
  if (node === null || typeof node !== "object") return false;
  if ("kind" in node && node.kind === "variable" && "name" in node) return node.name === variable;
  return Object.values(node).some((child) => reads(child, variable));
}

/**
 * The variable a widget writes on changing, if it is a control. A row of figures that says which one
 * was touched (ADR 0423) is not one: it is still a figure, that others filter.
 */
function writtenBy(document: DocumentObject, widget: unknown): string | null {
  for (const one of list(record(widget).interactions)) {
    const { on, action, variable, from } = record(one);
    if (action !== "set_variable" || from !== undefined) continue;
    const touched = record(record(document.variables)[String(variable)]).type === "field";
    if (on !== "select" || !touched) return text(variable);
  }
  return null;
}

/** Whether what is touched in a widget chooses the value of a variable. */
export const chooses = (widget: unknown, variable: string): boolean =>
  list(record(widget).interactions).some((one) => {
    const { action, variable: written, from } = record(one);
    return action === "set_variable" && written === variable && from !== undefined;
  });

/**
 * What a page is filtered with: what its controls write and what is chosen by touching it. A figure
 * that is touched to be drawn filters nothing (ADR 0423).
 */
function filterVariables(widgets: readonly unknown[], variables: unknown): readonly string[] {
  const written = widgets.flatMap((widget) =>
    list(record(widget).interactions).flatMap((one) => {
      const { on, action, variable, from } = record(one);
      if (action !== "set_variable") return [];
      const figure = record(record(variables)[String(variable)]).type === "field";
      return from === undefined && on === "select" && figure ? [] : [String(variable)];
    }),
  );
  return [...new Set(written)];
}

/** Those that return variables to the page value return those of all its filters. */
export function clearingAll(
  widgets: readonly unknown[],
  variables: unknown,
  types: readonly EditorWidgetType[],
): readonly unknown[] {
  const all = filterVariables(widgets, variables);
  if (all.length === 0) return widgets;
  return widgets.map((widget) => {
    const own = record(widget);
    if (!types.some((t) => t.type === own.type && t.clears === true)) return widget;
    const others = list(own.interactions).filter((one) => record(one).action !== "clear_variables");
    return {
      ...own,
      interactions: [...others, { on: "clear", action: "clear_variables", variables: all }],
    };
  });
}

/** A control: it writes a variable on change, or returns some to their value. */
export const isControl = (document: DocumentObject, widget: unknown) =>
  writtenBy(document, widget) !== null ||
  list(record(widget).interactions).some((one) => record(one).action === "clear_variables");

/** Whether some control writes the variable. */
const isWritten = (document: DocumentObject, variable: string) =>
  list(document.widgets).some((w) => writtenBy(document, w) === variable);

/** The widgets whose data can be filtered. */
const figures = (document: DocumentObject) =>
  list(document.widgets)
    .map(record)
    .filter((w) => !isControl(document, w) && (isRecord(w.data) || isRecord(w.modelData)));

function datasetOf(
  document: DocumentObject,
  alias: unknown,
  catalog: FilterCatalog,
): EditorDataset | undefined {
  const id = record(record(document.datasets)[String(alias)]).id;
  return catalog.datasets.find((d) => d.id === String(id).toLowerCase());
}

/** The controls of the page that write a variable, in their order. */
export function filterControls(document: DocumentObject): readonly FilterControl[] {
  return list(document.widgets).flatMap((raw): FilterControl[] => {
    const widget = record(raw);
    const variable = writtenBy(document, widget);
    const id = text(widget.id);
    const declaredType = record(record(document.variables)[variable ?? ""]).type;
    if (variable === null || id === null || typeof declaredType !== "string") return [];
    const variableType = declaredType as PageVariableType;
    const saved = record(widget.filtersBy);
    const data = record(widget.data);
    const own = list(record(data.slots).value)[0];
    const column = text(saved.column) ?? text(own);
    const dataset = text(saved.column) === null ? text(data.dataset) : text(saved.dataset);
    const offers = list(record(record(document.variables)[variable]).choices).length > 0;
    const columnTypes: readonly string[] = [
      "text",
      "number",
      "boolean",
      "choice",
      "date",
      "date_range",
      "list",
    ];
    return [
      {
        id,
        title: text(widget.title),
        widgetType: String(widget.type),
        variable,
        variableType,
        kind:
          variableType === "comparison"
            ? "comparison"
            : variableType === "choice" && offers
              ? "set"
              : columnTypes.includes(variableType)
                ? "column"
                : "other",
        binding: column !== null && dataset !== null ? { dataset, column } : null,
        declared: text(saved.column) !== null,
        ownDataset:
          dataset === null
            ? null
            : (text(record(record(document.datasets)[dataset]).id)?.toLowerCase() ?? null),
      },
    ];
  });
}

/**
 * The parameters of a dataset that a control of the page already gives a value to: the gallery does
 * not ask for them again.
 */
export function suppliedParameters(
  document: DocumentObject,
  dataset: EditorDataset,
): readonly string[] {
  return filterControls(document).flatMap((control) => {
    const variable = record(record(document.variables)[control.variable]);
    if (control.kind !== "column" || (variable.default ?? null) === null) return [];
    const parameter = drivenParameter(dataset, control, variable);
    return parameter ? [parameter.name] : [];
  });
}

/** The controls that no widget listens to: whoever reads the page would choose for nothing. */
export function idleControls(document: DocumentObject): readonly FilterControl[] {
  return filterControls(document).filter((control) => {
    const listened = list(document.widgets).some((raw) => {
      const widget = record(raw);
      if (widget.id === control.id) return false;
      const passes = list(widget.interactions).some((one) =>
        reads(record(one).pass, control.variable),
      );
      return (
        passes ||
        [widget.data, widget.modelData, widget.options].some((part) =>
          reads(part, control.variable),
        ) ||
        list(widget.visibleWhen).some((one) => record(one).name === control.variable)
      );
    });
    return !listened;
  });
}

/** The data of a widget with a change applied to its main result and to each additional one. */
function eachResult(
  data: Record<string, unknown>,
  change: (result: Record<string, unknown>) => Record<string, unknown>,
): Record<string, unknown> {
  const main = change(data);
  if (!isRecord(data.extra)) return main;
  return {
    ...main,
    extra: Object.fromEntries(
      Object.entries(data.extra).map(([name, one]) => [name, change(record(one))]),
    ),
  };
}

/** `node` with `key` set to `value`, or without it if there is nothing to put. */
function put(node: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  if (value !== undefined) return { ...node, [key]: value };
  const { [key]: _removed, ...rest } = node;
  return rest;
}

/** The filters of a shape or of a model question, without those that read the variable. */
const without = (filters: unknown, variable: string) =>
  list(filters).filter((f) => !reads(f, variable));

const ruleFor = (field: string, variable: string, type: unknown) => ({
  field,
  op: operator(type),
  value: { kind: "variable", name: variable },
});

/** The field of the first rule of a widget that reads the variable. */
function ruleField(widget: Record<string, unknown>, variable: string): string | null {
  const data = record(widget.data);
  const filters = [
    ...list(record(data.shape).filters),
    ...Object.values(record(data.extra)).flatMap((e) => list(record(record(e).shape).filters)),
    ...list(record(widget.modelData).filters),
  ];
  return text(record(filters.find((f) => reads(f, variable))).field);
}

/** What is left of a widget's data without its filters and comparisons. */
function otherThanRules(widget: Record<string, unknown>): unknown {
  const data = isRecord(widget.data)
    ? eachResult(widget.data, (result) => ({
        ...result,
        compare: undefined,
        shape: put(record(result.shape), "filters", undefined),
      }))
    : undefined;
  // In which days its sets are looked at filters none of its figures (ADR 0467).
  return [data, put(asksWithoutSets(widget), "filters", undefined)];
}

/** What it asks its model, without saying in which periods its sets are looked at. */
const asksWithoutSets = (widget: Record<string, unknown>) =>
  put(record(widget.modelData), "setsPeriod", undefined);

/** The dimensions of a model that filter all the metrics a widget asks, and with which columns. */
function modelCuts(model: EditorModel, measures: readonly unknown[]) {
  const asked = measures.map((name) =>
    model.fields.find((f) => f.role === "measure" && f.name === name),
  );
  return model.fields.filter(
    (field): field is EditorModelField =>
      field.role === "dimension" &&
      asked.every((m) => m !== undefined && cutColumns(model, m, field)),
  );
}

/** Whether a dimension, for those metrics, is exactly that column of that dataset. */
const isColumn = (
  model: EditorModel,
  measures: readonly unknown[],
  dimension: string,
  datasetId: string,
  column: string,
) =>
  measures.length > 0 &&
  measures.every((name) => {
    const named = (field: unknown) => model.fields.find((f) => f.name === field);
    const [measure, cut] = [named(name), named(dimension)];
    const sources = (measure && cut && cutColumns(model, measure, cut)) ?? [];
    return (
      sources.length > 0 && sources.every((s) => s.datasetId === datasetId && s.column === column)
    );
  });

/**
 * Whether the day of that column is, for those metrics, the common date: the date of each of their
 * tables, or that of a calendar, which is what the date of any table is joined to. The day of a
 * calendar says the same as the common date also of a table that is not joined to it, and only with
 * that one can the period be moved to compare it (ADR 0435).
 */
function isCommonDay(
  model: EditorModel,
  measures: readonly unknown[],
  datasetId: string,
  column: string,
): boolean {
  const all = model.tables ?? [];
  const tablesOf = (name: unknown): readonly (string | undefined)[] =>
    model.fields.find((f) => f.role === "measure" && f.name === name)?.tables ?? [undefined];
  const tables = measures.flatMap(tablesOf);
  const isIt = (day: { readonly table: string; readonly column: string }) =>
    day.column === column && all.find((one) => one.name === day.table)?.datasetId === datasetId;
  const ofCalendar = all.some(({ sameDate = [] }) => sameDate.some(isIt));
  return (
    tables.length > 0 &&
    tables.every((name) => {
      const own = all.find((one) => one.name === name);
      if (own === undefined || !own.date) return false;
      return ofCalendar || isIt({ table: own.name, column: own.date });
    })
  );
}

/**
 * What a control can filter a widget of a model by: the dimensions that filter all it measures and, if
 * none is the column of the control, that column, even if the model does not declare it (ADR 0368).
 * A control of no column has none of its own: of a period, that is the common date.
 */
function modelRules(
  model: EditorModel,
  widget: Record<string, unknown>,
  source: { readonly datasetId: string; readonly column: string } | null,
): { readonly cuts: readonly EditorModelField[]; readonly same: EditorModelField | null } {
  const measures = list(record(widget.modelData).measures);
  const own = modelOf(model, widget);
  const cuts = modelCuts(own, measures);
  const common = cuts.find((one) => one.levelRequired) ?? null;
  if (source === null) return { cuts, same: common };
  const { datasetId, column } = source;
  if (common !== null && isCommonDay(own, measures, datasetId, column)) {
    return { cuts, same: common };
  }
  const same = cuts.find((one) => isColumn(own, measures, one.name, datasetId, column));
  if (same !== undefined) return { cuts, same };
  for (const { name, datasetId: id } of model.tables ?? []) {
    const loose = id === datasetId ? looseAt(own, name, column) : null;
    if (loose === null || loose.column?.hidden === true) continue;
    const { model: brought, field } = bringing(own, loose, null);
    if (isColumn(brought, measures, field.name, datasetId, column)) {
      return { cuts: [...cuts, field], same: field };
    }
  }
  return { cuts, same: null };
}

/** The same, for what a control filters: its column or, in its own model, the cut it is called by. */
function rulesFor(
  model: EditorModel,
  widget: Record<string, unknown>,
  { ownDataset, sameIn }: FilterControl,
  column: string | null,
): ReturnType<typeof modelRules> {
  const source = ownDataset === null || column === null ? null : { datasetId: ownDataset, column };
  const found = modelRules(model, widget, source);
  if (sameIn === undefined) return found;
  const named =
    sameIn.model === model.id ? found.cuts.find((one) => one.name === sameIn.field) : undefined;
  return { ...found, same: named ?? (source === null ? null : found.same) };
}

/** The model a widget asks, by the name the page gives it. */
const askedModel = (
  document: DocumentObject,
  widget: Record<string, unknown>,
  catalog: FilterCatalog,
): EditorModel | undefined => {
  const alias = String(record(widget.modelData).model);
  const id = String(record(record(document.models)[alias]).id).toLowerCase();
  return catalog.models.find((one) => one.id === id);
};

/** The comparison a widget has against another period, or against the control's variable. */
function compared(widget: Record<string, unknown>): Record<string, unknown> | null {
  const data = record(widget.data);
  const results = [
    data,
    ...Object.values(record(data.extra)).map(record),
    record(widget.modelData),
  ];
  for (const result of results) {
    const against = record(record(result.compare).against);
    if (against.kind === "variable" || PERIOD_KINDS.includes(String(against.kind))) return against;
  }
  return null;
}

/** The comparison that a comparison variable starts with: that of its value in the page. */
const startingComparison = (document: DocumentObject, variable: string) =>
  record(record(record(document.variables)[variable]).default ?? { kind: "previous_period" });

const sameComparison = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  ["kind", "amount", "unit", "name"].every((key) => a[key] === b[key]);

/** What a control offers, if the page says it: the names of some sets. */
const offered = (document: DocumentObject, variable: string): readonly string[] =>
  list(record(record(document.variables)[variable]).choices).map((one) =>
    String(record(one).value),
  );

/** Whether that control can say which set a widget looks at: its model has all those it offers. */
function offersSets(
  document: DocumentObject,
  widget: Record<string, unknown>,
  variable: string,
  catalog: FilterCatalog,
): boolean {
  if (!isRecord(widget.modelData)) return false;
  const sets = new Set((askedModel(document, widget, catalog)?.sets ?? []).map((one) => one.name));
  return offered(document, variable).every((name) => sets.has(name));
}

/** The sets a widget looks at with those of the control, or without them. */
function withSets(
  modelData: Record<string, unknown>,
  variable: string,
  names: readonly string[],
  on: boolean,
): Record<string, unknown> {
  const kept = without(modelData.sets, variable);
  // What it looked at by itself is now said by the control, which offers it.
  const others = kept.filter((one) => !names.includes(String(record(one).value)));
  const sets = on ? [...others, { kind: "variable", name: variable }] : kept;
  return put(modelData, "sets", sets.length > 0 ? sets : undefined);
}

/** The same with its comparison said by the control, or as the page starts; `null` if it has none. */
function following(
  said: unknown,
  variable: string,
  on: boolean,
  fallback: Record<string, unknown>,
): Record<string, unknown> | null {
  const against = record(record(said).against);
  const applies = on
    ? against.kind === "variable" || PERIOD_KINDS.includes(String(against.kind))
    : against.kind === "variable" && against.name === variable;
  if (!applies) return null;
  return { ...record(said), against: on ? { kind: "variable", name: variable } : fallback };
}

/**
 * What a widget asks its model with that control saying its other period: that of its figures or, if they
 * are not compared, that of its sets. On stopping, it says neither of them.
 */
function periodSaid(
  modelData: Record<string, unknown>,
  variable: string,
  on: boolean,
  fallback: Record<string, unknown>,
): Record<string, unknown> {
  const compare = following(modelData.compare, variable, on, fallback);
  const next = compare === null ? modelData : { ...modelData, compare };
  if (on && compare !== null) return next;
  const said =
    on && periodAgainst(next.setsPeriod) === null
      ? { ...record(next.setsPeriod), against: fallback, until: "same_point" }
      : next.setsPeriod;
  const setsPeriod = following(said, variable, on, fallback);
  return setsPeriod === null ? next : { ...next, setsPeriod };
}

/** The widgets a control can filter, and which ones it filters. */
export function filterTargets(
  document: DocumentObject,
  control: FilterControl,
  catalog: FilterCatalog,
): readonly FilterTarget[] {
  const variable = record(record(document.variables)[control.variable]);
  const source = catalog.datasets.find((d) => d.id === control.ownDataset);
  const sourceType =
    control.columnType ?? source?.columns.find((c) => c.name === control.binding?.column)?.type;
  return figures(document).flatMap((widget): FilterTarget[] => {
    // Filtered by what is chosen in it, it would be left with that alone.
    if (chooses(widget, control.variable)) return [];
    const base = {
      id: String(widget.id),
      title: text(widget.title),
      widgetType: String(widget.type),
    };
    if (control.kind === "comparison") {
      // One whose figures are not compared can still look at its sets in another period (ADR 0467).
      const ofSets = looksAtSets(widget.modelData, askedModel(document, widget, catalog));
      const own = compared(widget);
      if (own === null && !ofSets) return [];
      const against = own ?? periodAgainst(record(widget.modelData).setsPeriod);
      return [
        {
          ...base,
          on: reads(widget, control.variable),
          locked: false,
          match:
            against === null ||
            sameComparison(against, startingComparison(document, control.variable)),
          choices: [],
          column: null,
          param: null,
        },
      ];
    }
    const on =
      reads(widget.data, control.variable) || reads(asksWithoutSets(widget), control.variable);
    if (control.kind === "set") {
      if (!offersSets(document, widget, control.variable, catalog)) return [];
      return [{ ...base, on, locked: false, match: true, choices: [], column: null, param: null }];
    }
    const own = isRecord(widget.data)
      ? datasetOf(document, widget.data.dataset, catalog)
      : undefined;
    const parameter =
      own && control.kind === "column" ? drivenParameter(own, control, variable) : undefined;
    if (own && parameter) {
      const bound = record(record(widget.data).params)[parameter.name];
      const current = record(bound);
      const readsIt = current.kind === "variable" && current.name === control.variable;
      // What another control fills, or has a fixed value, is not taken from it on its own.
      const free =
        bound === undefined ||
        readsIt ||
        (current.kind === "variable" && !isWritten(document, String(current.name)));
      const shared =
        variable.type === "date_range" ||
        variable.type === "date" ||
        parameter.needsValue ||
        own.id === control.ownDataset;
      return [
        {
          ...base,
          on,
          locked: readsIt && parameter.needsValue,
          match: free && shared,
          choices: [],
          column: null,
          param: parameter.name,
        },
      ];
    }
    const locked = reads(otherThanRules(widget), control.variable);
    let choices: readonly FilterChoice[] = [];
    let proposed: string | null = null;
    let match = false;
    if (control.kind === "column" && control.binding === null && isPeriod(variable.type)) {
      const model = askedModel(document, widget, catalog);
      const { cuts, same } = model ? modelRules(model, widget, null) : { cuts: [], same: null };
      const dates = cuts.filter((f) => filtersColumn(variable, f.type));
      choices = dates.map((f) => ({ value: f.name, label: f.label }));
      proposed = same?.name ?? null;
      match = same !== null;
    } else if (control.kind === "column" && control.binding !== null && sourceType !== undefined) {
      const column = control.binding.column;
      if (isRecord(widget.data)) {
        const dataset = datasetOf(document, widget.data.dataset, catalog);
        const usable = (dataset?.columns ?? []).filter((c) => filtersColumn(variable, c.type));
        choices = usable.map((c) => ({ value: c.name, label: c.label ?? c.name }));
        proposed = usable.some((c) => c.name === column) ? column : null;
        match = dataset !== undefined && dataset.id === control.ownDataset && proposed !== null;
      } else {
        const model = askedModel(document, widget, catalog);
        const found = model ? rulesFor(model, widget, control, column) : { cuts: [], same: null };
        const cuts = found.cuts.filter((f) => filtersColumn(variable, f.type));
        choices = cuts.map((f) => ({ value: f.name, label: f.label }));
        const same = cuts.find((f) => f === found.same);
        proposed = same?.name ?? cuts.find((f) => f.name === column)?.name ?? null;
        match = same !== undefined;
      }
    }
    return [
      {
        ...base,
        on,
        locked,
        // Whoever already reads the variable through a parameter is not filtered twice.
        match: match && !locked,
        choices,
        column: ruleField(widget, control.variable) ?? proposed,
        param: null,
      },
    ];
  });
}

/**
 * The operations that connect a widget to a control, or disconnect it. `column` is the column or
 * dimension it is filtered by; without it, the proposed one. Empty if there is nothing to change.
 */
export function connectOperations(
  document: DocumentObject,
  control: FilterControl,
  widgetId: string,
  on: boolean,
  catalog: FilterCatalog,
  column?: string,
): PageOperation[] {
  const widget = figures(document).find((w) => w.id === widgetId);
  const target = filterTargets(document, control, catalog).find((t) => t.id === widgetId);
  if (!widget || !target) return [];
  const variable = control.variable;
  const type = record(record(document.variables)[variable]).type;
  const field = column ?? target.column;
  if (target.param !== null) {
    return parameterOperations(document, control, widget, target.param, on, catalog);
  }
  if (on && control.kind === "column" && field === null) return [];

  const fallback = startingComparison(document, variable);

  if (isRecord(widget.modelData)) {
    if (control.kind === "comparison" || control.kind === "set") {
      const value =
        control.kind === "comparison"
          ? periodSaid(widget.modelData, variable, on, fallback)
          : settledSets(
              document,
              widgetId,
              withSets(widget.modelData, variable, offered(document, variable), on),
              askedModel(document, widget, catalog),
            );
      return [{ op: "widget.set", id: widgetId, path: "/modelData", value }];
    }
    const kept = without(widget.modelData.filters, variable);
    const filters = on && field !== null ? [...kept, ruleFor(field, variable, type)] : kept;
    const next = put(widget.modelData, "filters", filters.length > 0 ? filters : undefined);
    if (on && field !== null) {
      const model = askedModel(document, widget, catalog);
      const own =
        model &&
        rulesFor(model, widget, control, control.binding?.column ?? null).cuts.find(
          (f) => f.name === field,
        )?.own;
      if (own) next.columns = { ...record(next.columns), [field]: own };
    }
    pruneColumns(next);
    const value = settledDays(widget.modelData, next, askedModel(document, widget, catalog));
    return [{ op: "widget.set", id: widgetId, path: "/modelData", value }];
  }
  const next = eachResult(record(widget.data), (result) => {
    if (control.kind === "comparison") {
      const compare = following(result.compare, variable, on, fallback);
      return compare === null ? result : { ...result, compare };
    }
    const shape = record(result.shape);
    const kept = without(shape.filters, variable);
    const filters = on && field !== null ? [...kept, ruleFor(field, variable, type)] : kept;
    const changed = put(shape, "filters", filters.length > 0 ? filters : undefined);
    return put(result, "shape", Object.keys(changed).length > 0 ? changed : undefined);
  });
  return [{ op: "widget.set", id: widgetId, path: "/data", value: next }];
}

/** Whether a name appears anywhere inside a node. */
const mentions = (node: unknown, name: string): boolean =>
  node === name ||
  (node !== null && typeof node === "object" && Object.values(node).some((c) => mentions(c, name)));

/**
 * The operations that make a parameter of a widget's dataset read the control, or stop doing it. The
 * control's variable starts with what the parameter had, so that no figure changes on connecting.
 */
function parameterOperations(
  document: DocumentObject,
  control: FilterControl,
  widget: Record<string, unknown>,
  name: string,
  on: boolean,
  catalog: FilterCatalog,
): PageOperation[] {
  const data = record(widget.data);
  const parameter = datasetOf(document, data.dataset, catalog)?.parameters.find(
    (p) => p.name === name,
  );
  if (!parameter || (!on && parameter.needsValue)) return [];
  const variables = record(document.variables);
  const previous = record(record(data.params)[name]);
  const orphan =
    previous.kind === "variable" && previous.name !== control.variable
      ? String(previous.name)
      : null;
  const params = put(
    record(data.params),
    name,
    on ? { kind: "variable", name: control.variable } : undefined,
  );
  const next = eachResult({ ...data, params }, (result) => {
    const shape = record(result.shape);
    const kept = without(shape.filters, control.variable);
    const changed = put(shape, "filters", kept.length > 0 ? kept : undefined);
    return put(result, "shape", Object.keys(changed).length > 0 ? changed : undefined);
  });
  const id = String(widget.id);
  const operations: PageOperation[] = [{ op: "widget.set", id, path: "/data", value: next }];
  if (!on) return operations;
  const variable = record(variables[control.variable]);
  const start =
    (orphan === null ? null : record(variables[orphan]).default) ??
    (parameter.needsValue ? parameterDefault(parameter) : parameter.default);
  if ((variable.default ?? null) === null && (start ?? null) !== null) {
    operations.push({
      op: "variable.set",
      name: control.variable,
      value: { ...variable, default: start },
    });
  }
  // The variable that was only there to fill this parameter goes away with its last reader.
  const rest = list(document.widgets).map((w) =>
    record(w).id === id ? { ...record(w), data: next } : w,
  );
  if (orphan !== null && !isWritten(document, orphan) && !mentions(rest, orphan)) {
    operations.push({ op: "variable.remove", name: orphan });
  }
  return operations;
}

/** The operations that save which column a control filters, declaring its dataset if needed. */
export function bindOperations(
  document: DocumentObject,
  controlId: string,
  alias: string,
  datasetId: string,
  column: string,
): PageOperation[] {
  const declared = Object.hasOwn(record(document.datasets), alias);
  return [
    ...(declared ? [] : [{ op: "dataset.add" as const, name: alias, value: { id: datasetId } }]),
    {
      op: "widget.set" as const,
      id: controlId,
      path: "/filtersBy",
      value: { dataset: alias, column },
    },
  ];
}

/**
 * The document with the operations applied, in the current version of the page; `null` if the page
 * does not accept them (it has some other problem, or a cap is reached).
 */
export function applyFilterOperations(
  document: DocumentObject,
  operations: readonly PageOperation[],
): DocumentObject | null {
  if (operations.length === 0) return document;
  let page: Page;
  try {
    page = pageDocument.parse(document).value;
  } catch {
    return null;
  }
  const applied = applyPageChange(page, { operations });
  return applied.ok ? { ...applied.page, schemaVersion: pageDocument.currentVersion } : null;
}

/** The page with that value as the one a variable starts with; `null` if it does not take it (ADR 0434). */
export function startWith(
  document: DocumentObject,
  variable: string,
  value: PageVariableValue,
): DocumentObject | null {
  const declared = record(document.variables)[variable];
  if (!isRecord(declared)) return null;
  return applyFilterOperations(document, [
    { op: "variable.set", name: variable, value: { ...declared, default: value } },
  ]);
}

/** Whether the page has something a filter could filter: without it, that none does is no news. */
export const hasFigures = (document: DocumentObject): boolean => figures(document).length > 0;

/** The page with that widget connected to (or disconnected from) that control. */
export function connect(
  document: DocumentObject,
  controlId: string,
  widgetId: string,
  on: boolean,
  catalog: FilterCatalog,
  column?: string,
): DocumentObject | null {
  const control = filterControls(document).find((c) => c.id === controlId);
  if (!control) return document;
  // Ticking also saves what the control filters, so that widgets added afterwards follow it.
  const saved =
    on && !control.declared && control.binding !== null
      ? [
          {
            op: "widget.set" as const,
            id: controlId,
            path: "/filtersBy",
            value: control.binding,
          },
        ]
      : [];
  return applyFilterOperations(document, [
    ...saved,
    ...connectOperations(document, control, widgetId, on, catalog, column),
  ]);
}

/**
 * The page with what a just added widget brings connected: a new control, to every widget of the
 * same data; a new figure, to every control that says what it filters. Nothing else is touched: a
 * widget somebody unticked stays unticked, and saved controls stay as they were.
 */
export function connectAdded(
  document: DocumentObject,
  added: string,
  catalog: FilterCatalog,
): DocumentObject {
  const controls = filterControls(document);
  const isNewControl = controls.some((c) => c.id === added);
  let next = document;
  for (const control of controls) {
    if (isNewControl && control.id !== added) continue;
    for (const target of filterTargets(next, control, catalog)) {
      if (!isNewControl && target.id !== added) continue;
      // A column is only followed if the control says which; a parameter says it by itself, and a
      // period over a model too: it is of its common date.
      const follows =
        control.declared ||
        (control.binding === null && isPeriod(control.variableType)) ||
        control.kind === "comparison" ||
        control.kind === "set" ||
        target.param !== null;
      if (!isNewControl && !follows) continue;
      if (!target.match || target.on) continue;
      next = connect(next, control.id, target.id, true, catalog) ?? next;
    }
  }
  return next;
}

/**
 * The control filtering another column (or saying for the first time which one). Those it was
 * filtering follow it; if it was filtering none, those of the same data are connected.
 */
export function rebind(
  document: DocumentObject,
  controlId: string,
  datasetId: string,
  column: string,
  catalog: FilterCatalog,
): DocumentObject | null {
  const declared = record(document.datasets);
  const found = Object.keys(declared).find(
    (name) => String(record(declared[name]).id).toLowerCase() === datasetId,
  );
  let alias = found ?? "data";
  for (let n = 2; found === undefined && Object.hasOwn(declared, alias); n += 1) {
    alias = `data_${n}`;
  }
  const before = filterControls(document).find((c) => c.id === controlId);
  if (!before) return document;
  const on = filterTargets(document, before, catalog).filter((t) => t.on && !t.locked);
  let next = applyFilterOperations(
    document,
    bindOperations(document, controlId, alias, datasetId, column),
  );
  if (next === null) return null;
  const control = filterControls(next).find((c) => c.id === controlId);
  if (!control) return next;
  for (const target of filterTargets(next, control, catalog)) {
    // A parameter does not depend on which column the control filters.
    if (target.param !== null && target.on) continue;
    const followed = on.some((t) => t.id === target.id);
    if (followed) {
      // One that does not have the new column is left without the filter, not with the old one.
      const field = target.match ? proposedColumn(next, control, target.id, catalog) : null;
      next = connect(next, controlId, target.id, field !== null, catalog, field ?? undefined);
    } else if (on.length === 0 && target.match) {
      next = connect(next, controlId, target.id, true, catalog);
    }
    if (next === null) return null;
  }
  return next;
}

/** What a widget would be filtered by if it were ticked now, without looking at its rules. */
function proposedColumn(
  document: DocumentObject,
  control: FilterControl,
  widgetId: string,
  catalog: FilterCatalog,
): string | null {
  const bare = applyFilterOperations(
    document,
    connectOperations(document, control, widgetId, false, catalog),
  );
  if (bare === null) return null;
  return filterTargets(bare, control, catalog).find((t) => t.id === widgetId)?.column ?? null;
}
