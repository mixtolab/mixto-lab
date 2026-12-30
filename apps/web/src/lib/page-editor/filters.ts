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
  pageDocument,
} from "@mixto/core";
import { isRecord } from "./document";
import type { DocumentObject, EditorDataset, EditorModel, EditorModelField } from "./model";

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
  /** `column`: it filters a column; `comparison`: what widgets are compared with. */
  readonly kind: "column" | "comparison" | "other";
  /** What is saved in the control or, if not, what its own options come from. */
  readonly binding: FilterBinding | null;
  /** The binding is saved: widgets added afterwards are connected. */
  readonly declared: boolean;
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
}

const NUMBERS: readonly DatasetColumnType[] = ["integer", "decimal", "float"];
const DAYS: readonly DatasetColumnType[] = ["date", "datetime"];
const PERIOD_KINDS: readonly string[] = ["previous_period", "previous_year", "shift", "rule"];

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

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

const operator = (type: unknown) =>
  type === "list" ? "in" : type === "date_range" ? "between" : "eq";

/** Whether a node names the variable anywhere inside. */
function reads(node: unknown, variable: string): boolean {
  if (node === null || typeof node !== "object") return false;
  if ("kind" in node && node.kind === "variable" && "name" in node) return node.name === variable;
  return Object.values(node).some((child) => reads(child, variable));
}

/** The variable a widget writes on changing, if it is a control. */
function writtenBy(widget: unknown): string | null {
  for (const one of list(record(widget).interactions)) {
    const { action, variable, from } = record(one);
    if (action === "set_variable" && from === undefined) return text(variable);
  }
  return null;
}

/** A control: it writes a variable on change, or returns some to their value. */
const isControl = (widget: unknown) =>
  writtenBy(widget) !== null ||
  list(record(widget).interactions).some((one) => record(one).action === "clear_variables");

/** The widgets whose data can be filtered. */
const figures = (document: DocumentObject) =>
  list(document.widgets)
    .map(record)
    .filter((w) => !isControl(w) && (isRecord(w.data) || isRecord(w.modelData)));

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
    const variable = writtenBy(widget);
    const id = text(widget.id);
    const declaredType = record(record(document.variables)[variable ?? ""]).type;
    if (variable === null || id === null || typeof declaredType !== "string") return [];
    const variableType = declaredType as PageVariableType;
    const saved = record(widget.filtersBy);
    const data = record(widget.data);
    const own = list(record(data.slots).value)[0];
    const column = text(saved.column) ?? text(own);
    const dataset = text(saved.column) === null ? text(data.dataset) : text(saved.dataset);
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
            : columnTypes.includes(variableType)
              ? "column"
              : "other",
        binding: column !== null && dataset !== null ? { dataset, column } : null,
        declared: text(saved.column) !== null,
      },
    ];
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
  return [data, put(record(widget.modelData), "filters", undefined)];
}

/** The dimensions of a model that filter all the metrics a widget asks, and with which columns. */
function modelCuts(model: EditorModel, measures: readonly unknown[]) {
  const asked = measures.map((name) =>
    model.fields.find((f) => f.role === "measure" && f.name === name),
  );
  return model.fields.filter(
    (field): field is EditorModelField =>
      field.role === "dimension" && asked.every((m) => m?.cuts?.[field.name] !== undefined),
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
    const sources = model.fields.find((f) => f.name === name)?.cuts?.[dimension] ?? [];
    return (
      sources.length > 0 && sources.every((s) => s.datasetId === datasetId && s.column === column)
    );
  });

/** The comparison a widget has against another period, or against the control's variable. */
function compared(widget: Record<string, unknown>): Record<string, unknown> | null {
  const data = record(widget.data);
  const results = [data, ...Object.values(record(data.extra)).map(record)];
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

/** The widgets a control can filter, and which ones it filters. */
export function filterTargets(
  document: DocumentObject,
  control: FilterControl,
  catalog: FilterCatalog,
): readonly FilterTarget[] {
  const variable = record(record(document.variables)[control.variable]);
  const source =
    control.binding === null ? undefined : datasetOf(document, control.binding.dataset, catalog);
  const sourceType = source?.columns.find((c) => c.name === control.binding?.column)?.type;
  return figures(document).flatMap((widget): FilterTarget[] => {
    const base = {
      id: String(widget.id),
      title: text(widget.title),
      widgetType: String(widget.type),
    };
    if (control.kind === "comparison") {
      const against = compared(widget);
      if (against === null) return [];
      return [
        {
          ...base,
          on: reads(widget, control.variable),
          locked: false,
          match: sameComparison(against, startingComparison(document, control.variable)),
          choices: [],
          column: null,
        },
      ];
    }
    const on = reads(widget.data, control.variable) || reads(widget.modelData, control.variable);
    const locked = reads(otherThanRules(widget), control.variable);
    let choices: readonly FilterChoice[] = [];
    let proposed: string | null = null;
    let match = false;
    if (control.kind === "column" && control.binding !== null && sourceType !== undefined) {
      const column = control.binding.column;
      if (isRecord(widget.data)) {
        const dataset = datasetOf(document, widget.data.dataset, catalog);
        const usable = (dataset?.columns ?? []).filter((c) => filtersColumn(variable, c.type));
        choices = usable.map((c) => ({ value: c.name, label: c.label ?? c.name }));
        proposed = usable.some((c) => c.name === column) ? column : null;
        match = dataset !== undefined && dataset.id === source?.id && proposed !== null;
      } else {
        const alias = String(record(widget.modelData).model);
        const id = String(record(record(document.models)[alias]).id).toLowerCase();
        const model = catalog.models.find((m) => m.id === id);
        const measures = list(record(widget.modelData).measures);
        const cuts = model
          ? modelCuts(model, measures).filter((f) => filtersColumn(variable, f.type))
          : [];
        choices = cuts.map((f) => ({ value: f.name, label: f.label }));
        const same = model
          ? cuts.find((f) => isColumn(model, measures, f.name, String(source?.id), column))
          : undefined;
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
  if (on && control.kind === "column" && field === null) return [];

  if (isRecord(widget.modelData)) {
    const kept = without(widget.modelData.filters, variable);
    const filters = on && field !== null ? [...kept, ruleFor(field, variable, type)] : kept;
    const next = put(widget.modelData, "filters", filters.length > 0 ? filters : undefined);
    return [{ op: "widget.set", id: widgetId, path: "/modelData", value: next }];
  }
  const fallback = startingComparison(document, variable);
  const next = eachResult(record(widget.data), (result) => {
    if (control.kind === "comparison") {
      const against = record(record(result.compare).against);
      const applies = on
        ? against.kind === "variable" || PERIOD_KINDS.includes(String(against.kind))
        : against.kind === "variable" && against.name === variable;
      if (!applies) return result;
      const value = on ? { kind: "variable", name: variable } : fallback;
      return { ...result, compare: { ...record(result.compare), against: value } };
    }
    const shape = record(result.shape);
    const kept = without(shape.filters, variable);
    const filters = on && field !== null ? [...kept, ruleFor(field, variable, type)] : kept;
    const changed = put(shape, "filters", filters.length > 0 ? filters : undefined);
    return put(result, "shape", Object.keys(changed).length > 0 ? changed : undefined);
  });
  return [{ op: "widget.set", id: widgetId, path: "/data", value: next }];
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
    if (
      isNewControl ? control.id !== added : !(control.declared || control.kind === "comparison")
    ) {
      continue;
    }
    for (const target of filterTargets(next, control, catalog)) {
      if (!isNewControl && target.id !== added) continue;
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
