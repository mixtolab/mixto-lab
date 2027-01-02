/**
 * «Touch a row and the page is filtered by it» (ADR 0451): what of a touched row other widgets are
 * filtered by, and which ones. The truth is in the document, as with the filters (ADR 0325): the
 * widget writes a variable with a field of the touched point, and those it filters read it. To
 * connect one is the same as connecting it to a control that filters that column.
 *
 * No widget type is named: what can be touched says which point it was, and what separates its points
 * is what they can be filtered by.
 *
 * If the page already has a filter that chooses the same, what is touched can move that one
 * (ADR 0473): then there is a single value, in sight, and not two that may say different things.
 */
import { type DatasetColumnType, PAGE_MAX_VARIABLES, type PageVariableType } from "@mixto/core";
import { columnRole } from "./column-use";
import { isRecord, nameFrom } from "./document";
import {
  applyFilterOperations,
  clearingAll,
  connect,
  connectOperations,
  type FilterCatalog,
  type FilterControl,
  type FilterTarget,
  filterControls,
  filterTargets,
  reads,
} from "./filters";
import type {
  DocumentObject,
  EditorModel,
  EditorModelField,
  EditorWidgetType,
  LocalizedName,
} from "./model";
import { sourceOf } from "./place-field";
import { withoutItsVariables } from "./structure";

type Dict = Record<string, unknown>;
const record = (value: unknown): Dict => (isRecord(value) ? value : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export interface TouchCatalog extends FilterCatalog {
  readonly types: readonly EditorWidgetType[];
}

/** What a touched point says of itself, and others can be filtered by. */
export interface TouchedField {
  /** As it comes out of the data of the widget. */
  readonly field: string;
  readonly label: string;
  /** The variable it writes; `null` while it filters nothing. */
  readonly variable: string | null;
}

interface Known extends TouchedField {
  readonly type: DatasetColumnType;
  /** The only column it is, if it is only one. */
  readonly column: { readonly datasetId: string; readonly name: string } | null;
  /** The model it is of, where others call it the same. */
  readonly model: string | null;
}

const widgetsOf = (document: DocumentObject | null) => list(document?.widgets).map(record);
const widgetIn = (document: DocumentObject | null, id: unknown) =>
  widgetsOf(document).find((one) => one.id === id);

/** The event of a widget that says which point was touched. */
function pointEvent(widget: Dict, { types }: TouchCatalog) {
  const events = types.find((one) => one.type === widget.type)?.events ?? {};
  return Object.entries(events).find(([, event]) => event.point);
}

/** What touching it is called, as its type says it; `null` if it does not say what was touched. */
export function touchName(
  document: DocumentObject,
  id: string,
  catalog: TouchCatalog,
): LocalizedName | null {
  const widget = widgetIn(document, id);
  return (widget && pointEvent(widget, catalog)?.[1].label) ?? null;
}

/**
 * The type of the variable that keeps a touched value. What is not written the same way everywhere (an
 * amount with decimals, an instant) is not something to look for the others with.
 */
function variableTypeFor(type: DatasetColumnType): PageVariableType | null {
  if (type === "text" || type === "boolean" || type === "date") return type;
  return type === "integer" ? "number" : null;
}

/** The only column a cut of a model is, by the dataset of its table. */
function columnOf(model: EditorModel, { own, columns = [] }: EditorModelField): Known["column"] {
  const [only, ...others] =
    own === undefined
      ? columns
      : own.kind === "rows"
        ? []
        : [{ table: own.table, column: own.column }];
  if (only === undefined || others.length > 0) return null;
  const table = model.tables?.find((one) => one.name === only.table);
  return table === undefined ? null : { datasetId: table.datasetId, name: only.column };
}

/** The variable a widget writes with that field of what is touched. */
function writtenWith(widget: Dict, event: string, field: string): string | null {
  const found = list(widget.interactions)
    .map(record)
    .find(
      (one) =>
        one.on === event && one.action === "set_variable" && record(one.from).field === field,
    );
  return found === undefined ? null : String(found.variable);
}

function knownOf(
  document: DocumentObject | null,
  widget: Dict | undefined,
  catalog: TouchCatalog,
): readonly Known[] {
  if (document === null || widget === undefined) return [];
  const [event] = pointEvent(widget, catalog) ?? [];
  const source = event === undefined ? null : sourceOf(document, widget, catalog);
  if (event === undefined || source === null) return [];
  const written = (field: string) => writtenWith(widget, event, field);
  if (source.kind === "model") {
    return list(record(widget.modelData).by).flatMap((one): Known[] => {
      const { dimension, level } = record(one);
      const field = source.model.fields.find(({ name }) => name === dimension);
      // A month is many days: what is touched is not one of the values the others have.
      if (field === undefined || (level ?? null) !== null) return [];
      const { name, label, type, own } = field;
      const model = own === undefined ? source.model.id : null;
      const column = columnOf(source.model, field);
      return [{ field: name, label, type, column, model, variable: written(name) }];
    });
  }
  const { dataset } = source;
  const data = record(widget.data);
  const shape = record(data.shape);
  const grouped = shape.groupBy !== undefined || shape.measures !== undefined;
  const shown = new Set(Object.values(record(data.slots)).flatMap(list));
  return dataset.columns.flatMap((column): Known[] => {
    const { name, type } = column;
    const separates = grouped
      ? list(shape.groupBy).includes(name)
      : shown.has(name) && columnRole(column) === "dimension";
    if (!separates) return [];
    const label = column.label ?? name;
    const where = { datasetId: dataset.id, name };
    return [{ field: name, label, type, column: where, model: null, variable: written(name) }];
  });
}

const canBeKept = ({ type }: Known) => variableTypeFor(type) !== null;

/** What a touched point of that widget says, in the order its data has it; empty: nothing to offer. */
export const touchedFields = (
  document: DocumentObject,
  id: string,
  catalog: TouchCatalog,
): readonly TouchedField[] =>
  knownOf(document, widgetIn(document, id), catalog)
    .filter(canBeKept)
    .map(({ field, label, variable }) => ({ field, label, variable }));

const freeName = (taken: Dict, base: string): string => {
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? base : `${base}_${n}`;
    if (!Object.hasOwn(taken, name)) return name;
  }
};

/** The page with that field of what is touched in a variable, and what it is as a filter. */
function asControl(
  document: DocumentObject,
  widget: Dict,
  known: Known,
  event: string,
): { readonly document: DocumentObject; readonly control: FilterControl } | null {
  const variables = record(document.variables);
  const type = variableTypeFor(known.type);
  const declared = known.variable === null ? undefined : variables[known.variable];
  const variable = known.variable ?? freeName(variables, nameFrom(known.label, "chosen"));
  const control = (variableType: PageVariableType): FilterControl => ({
    id: String(widget.id),
    title: null,
    widgetType: String(widget.type),
    variable,
    variableType,
    kind: "column",
    binding: { dataset: "", column: known.column?.name ?? known.field },
    declared: false,
    ownDataset: known.column?.datasetId ?? null,
    columnType: known.type,
    ...(known.model === null ? {} : { sameIn: { model: known.model, field: known.field } }),
  });
  if (declared !== undefined) {
    return { document, control: control(record(declared).type as PageVariableType) };
  }
  if (type === null || Object.keys(variables).length >= PAGE_MAX_VARIABLES) return null;
  const from = { kind: "point", field: known.field };
  const interaction = { on: event, action: "set_variable", variable, from };
  return {
    document: {
      ...document,
      variables: {
        ...variables,
        [variable]: { type, label: known.label.slice(0, 80), default: null },
      },
      widgets: widgetsOf(document).map((one) =>
        one.id === widget.id
          ? { ...one, interactions: [...list(one.interactions), interaction] }
          : one,
      ),
    },
    control: control(type),
  };
}

function preparing(document: DocumentObject, id: string, field: string, catalog: TouchCatalog) {
  const widget = widgetIn(document, id);
  const [event] = (widget && pointEvent(widget, catalog)) ?? [];
  const known = knownOf(document, widget, catalog).find((one) => one.field === field);
  if (widget === undefined || event === undefined || known === undefined) return null;
  return asControl(document, widget, known, event);
}

/** The widgets that can be filtered by that field of what is touched, and which ones are. */
export function touchedTargets(
  document: DocumentObject,
  id: string,
  field: string,
  catalog: TouchCatalog,
): readonly FilterTarget[] {
  const ready = preparing(document, id, field, catalog);
  if (ready === null) return [];
  // Filtered by what is touched in it, it would be left with that row alone.
  return filterTargets(ready.document, ready.control, catalog).filter((one) => one.id !== id);
}

/** The page without what wrote a variable nobody reads any more, nor the variable. */
function withoutIdle(document: DocumentObject, variable: string): DocumentObject {
  const writes = (one: unknown) =>
    record(one).action === "set_variable" && record(one).variable === variable;
  const interactionsOf = (widget: Dict) => list(widget.interactions);
  const read = widgetsOf(document).some(
    ({ visibleWhen, ...widget }) =>
      reads(widget, variable) || list(visibleWhen).some((one) => record(one).name === variable),
  );
  const writing = widgetsOf(document).flatMap((one) => interactionsOf(one).filter(writes));
  // What a control writes is of that control.
  if (read || writing.some((one) => record(one).from === undefined)) return document;
  const silent = {
    ...document,
    widgets: widgetsOf(document).map((widget) => {
      const { interactions: _all, ...rest } = widget;
      const kept = interactionsOf(widget).filter((one) => !writes(one));
      if (kept.length === interactionsOf(widget).length) return widget;
      return kept.length > 0 ? { ...widget, interactions: kept } : rest;
    }),
  };
  const gone = writing.length > 0 ? writing : [{ action: "set_variable", variable }];
  return withoutItsVariables(silent, { interactions: gone });
}

/**
 * The page with that widget filtered by what is touched in the other one, or not any more. `column`:
 * which of its own, if its data is not the same. `null`: the page does not take it.
 */
export function filterByTouched(
  document: DocumentObject,
  id: string,
  field: string,
  target: string,
  on: boolean,
  catalog: TouchCatalog,
  column?: string,
): DocumentObject | null {
  const ready = preparing(document, id, field, catalog);
  if (ready === null || target === id) return document;
  const { control } = ready;
  const operations = connectOperations(ready.document, control, target, on, catalog, column);
  if (operations.length === 0) return document;
  const next = applyFilterOperations(ready.document, operations);
  if (next === null) return null;
  return on ? returningAll(next, catalog) : withoutIdle(next, control.variable);
}

/** The page with what returns its filters returning this one too: it is seen in no control. */
const returningAll = (document: DocumentObject, { types }: TouchCatalog): DocumentObject => ({
  ...document,
  widgets: clearingAll(widgetsOf(document), document.variables, types),
});

/** A filter of the page that chooses the same as what is touched. */
export interface MovedFilter {
  readonly id: string;
  readonly title: string | null;
  readonly widgetType: string;
  /** What is touched is chosen in it. */
  readonly on: boolean;
}

/** Whether a filter of the page can be given a touched value: one, or one more of those it takes. */
function takes({ type, itemType }: Dict, touched: DatasetColumnType): boolean {
  const kept = variableTypeFor(touched);
  if (kept === null) return false;
  if (type === "list") return kept === (itemType === "number" ? "number" : "text");
  return type === kept || (type === "choice" && kept === "text");
}

/** The filters of the page that what is touched can move: those of the same column of the same data. */
export function movedFilters(
  document: DocumentObject,
  id: string,
  field: string,
  catalog: TouchCatalog,
): readonly MovedFilter[] {
  const known = knownOf(document, widgetIn(document, id), catalog).find(
    (one) => one.field === field,
  );
  if (known === undefined) return [];
  return filterControls(document).flatMap((control): MovedFilter[] => {
    const { variable, title, widgetType } = control;
    const declared = record(record(document.variables)[variable]);
    if (control.kind !== "column" || !takes(declared, known.type)) return [];
    // While it moves it, it is not one of those it filters.
    const apart = withoutWriting(document, id, variable);
    const own = filterTargets(apart, control, catalog).find((one) => one.id === id);
    if (!own?.match || own.param !== null || own.column !== field) return [];
    return [{ id: control.id, title, widgetType, on: known.variable === variable }];
  });
}

/**
 * The page with what is touched chosen in that filter, or not any more. The widget shows all it has and
 * marks the chosen one: what it filtered by itself is now filtered by that one. `null`: the page does
 * not take it.
 */
export function moveFilter(
  document: DocumentObject,
  id: string,
  field: string,
  controlId: string,
  on: boolean,
  catalog: TouchCatalog,
): DocumentObject | null {
  const control = filterControls(document).find((one) => one.id === controlId);
  const offered = movedFilters(document, id, field, catalog).find((one) => one.id === controlId);
  const [event] = pointEvent(widgetIn(document, id) ?? {}, catalog) ?? [];
  if (control === undefined || offered === undefined || event === undefined) return document;
  if (offered.on === on) return document;
  const { variable } = control;
  if (!on) return connect(withoutWriting(document, id, variable), controlId, id, true, catalog);
  let out = document;
  // Two at once would be two values again: the one of another filter, or one of its own.
  for (const other of movedFilters(out, id, field, catalog)) {
    if (other.on) out = moveFilter(out, id, field, other.id, false, catalog) ?? out;
  }
  const filtered = touchedTargets(out, id, field, catalog).filter((one) => one.on);
  for (const target of filtered) {
    out = filterByTouched(out, id, field, target.id, false, catalog) ?? out;
  }
  const loose = applyFilterOperations(out, connectOperations(out, control, id, false, catalog));
  if (loose === null) return null;
  const from = { kind: "point", field };
  out = {
    ...loose,
    widgets: widgetsOf(loose).map((one) =>
      one.id === id
        ? {
            ...one,
            interactions: [
              ...list(one.interactions),
              { on: event, action: "set_variable", variable, from },
            ],
          }
        : one,
    ),
  };
  for (const { id: target, column } of filtered) {
    const now = filterTargets(out, control, catalog).find((one) => one.id === target);
    // By the column it was filtered by: of other data, whoever builds the page already said which.
    if (now === undefined || now.on || now.locked) continue;
    out = connect(out, controlId, target, true, catalog, column ?? undefined) ?? out;
  }
  return out;
}

/**
 * The document `next` with what each touched widget filters, as it was left: one that is now separated by
 * something else filters by that, where it can, and one that is gone filters nothing. A value nobody
 * can choose any more would be a filter that is not seen. It goes over every change of the editor,
 * wherever it is made from.
 */
export function followTouchedRow(
  before: DocumentObject | null,
  next: DocumentObject,
  catalog: TouchCatalog,
): DocumentObject {
  let out = next;
  for (const was of widgetsOf(before)) {
    if (same(was, widgetIn(next, was.id))) continue;
    for (const old of knownOf(before, was, catalog)) {
      if (old.variable === null) continue;
      out = followField(before, out, was, old, old.variable, catalog);
    }
  }
  return out;
}

function followField(
  before: DocumentObject | null,
  next: DocumentObject,
  was: Dict,
  old: Known,
  variable: string,
  catalog: TouchCatalog,
): DocumentObject {
  const id = String(was.id);
  const now = widgetIn(next, id);
  const said = knownOf(next, now, catalog).find((one) => one.variable === variable);
  if (before === null || said?.field === old.field) return next;
  const shared = filterControls(next).find((one) => one.variable === variable);
  if (shared !== undefined) {
    // It said the value of a filter of the page, and it does not have it any more: it is filtered
    // by that one as any other.
    const apart = withoutWriting(next, id, variable);
    const own = filterTargets(apart, shared, catalog).find((one) => one.id === id);
    return own?.match ? (connect(apart, shared.id, id, true, catalog) ?? apart) : apart;
  }
  const others = widgetsOf(next).filter((one) => one.id !== id);
  const written = others.some((one) =>
    list(one.interactions).some((each) => record(each).variable === variable),
  );
  if (written) return next;
  const filtered = touchedTargets(before, id, old.field, catalog).filter((one) => one.on);
  const [event] = pointEvent(was, catalog) ?? [];
  const known = event === undefined ? null : asControl(before, was, old, event);
  const type = said === undefined ? null : variableTypeFor(said.type);
  // What it does not say any more it does not write either, or the page would not be taken.
  let out = type === null ? withoutWriting(next, id, variable) : next;
  for (const target of filtered) {
    if (known === null || widgetIn(out, target.id) === undefined) continue;
    const loose = connectOperations(out, known.control, target.id, false, catalog);
    out = applyFilterOperations(out, loose) ?? out;
  }
  if (said === undefined || type === null) return withoutIdle(out, variable);
  const declared = { ...record(record(out.variables)[variable]), type, label: said.label };
  out = {
    ...out,
    variables: { ...record(out.variables), [variable]: { ...declared, default: null } },
  };
  for (const target of touchedTargets(out, id, said.field, catalog)) {
    if (!target.match || !filtered.some((one) => one.id === target.id)) continue;
    out = filterByTouched(out, id, said.field, target.id, true, catalog) ?? out;
  }
  return withoutIdle(out, variable);
}

/** The page with that widget not writing that variable. */
const withoutWriting = (
  document: DocumentObject,
  id: string,
  variable: string,
): DocumentObject => ({
  ...document,
  widgets: widgetsOf(document).map((widget) => {
    if (widget.id !== id) return widget;
    const { interactions, ...silent } = widget;
    const kept = list(interactions).filter((one) => record(one).variable !== variable);
    return kept.length > 0 ? { ...widget, interactions: kept } : silent;
  }),
});
