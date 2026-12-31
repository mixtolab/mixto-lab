/**
 * What the panel changes of a widget of the page (ADR 0329). Each function gives the document with
 * that one change and leaves the rest as it was, without naming any type: where each thing goes comes
 * from what the type declares. Like the gallery, it writes the same document as whoever writes it by
 * hand, and whoever decides whether it is valid is the server.
 */
import type { PanelValueControl } from "@mixto/widgets";
import { isRecord } from "./document";
import {
  type Aggregation,
  aggregationsFor,
  columnsFor,
  type FieldPick,
  GALLERY_COMPARISONS,
  isBox,
  newMeasureName,
  parameterVariable,
  periodParameters,
} from "./insert-widget";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorPanel,
  EditorSeries,
  EditorSlot,
  EditorWidgetType,
} from "./model";
import { levelOf, type ModelChoice, modelDataFor, nextModelPick } from "./model-widget";

type Dict = Record<string, unknown>;

const record = (value: unknown): Dict => (isRecord(value) ? value : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The widget with that id, as the document has it. */
export function widgetIn(document: DocumentObject | null, id: string): Dict | null {
  const found = list(document?.widgets).find((one) => isRecord(one) && one.id === id);
  return isRecord(found) ? found : null;
}

/** The document with that widget changed by `change`, over a copy. */
function changed(
  document: DocumentObject,
  id: string,
  change: (widget: Dict, document: DocumentObject) => void,
): DocumentObject {
  const next: DocumentObject = structuredClone(document);
  const widget = widgetIn(next, id);
  if (widget) change(widget, next);
  return next;
}

const LAYOUTS = ["phone", "tablet", "desktop"] as const;

/** The boxes of the same grid as the widget: those of the page, or those of its container. */
function besideIn(document: DocumentObject, widget: Dict, layout: (typeof LAYOUTS)[number]) {
  const { parent } = record(widget.layout);
  return list(document.widgets).flatMap((one) => {
    const placed = record(record(one).layout);
    const box = placed[layout];
    return isBox(box) && same(placed.parent, parent) ? [box] : [];
  });
}

/** How many rows of the grid the widget takes on a computer; `null` if its layout does not say. */
export function heightOf(widget: Readonly<Dict>): number | null {
  const box = record(widget.layout).desktop;
  return isBox(box) ? box.h : null;
}

/**
 * Gives a widget that many rows, on every screen. Those that go beside it with its same height
 * keep it, so that the row stays even, and what is under them moves by as much: neither a gap nor
 * one over another.
 */
export function setHeight(document: DocumentObject, id: string, rows: number): DocumentObject {
  return changed(document, id, (widget, next) => {
    for (const layout of LAYOUTS) {
      const own = record(widget.layout)[layout];
      if (!isBox(own)) continue;
      const { y, h } = own;
      const all = besideIn(next, widget, layout);
      const row = all.filter((box) => box.y === y && box.h === h);
      const under = all.filter((box) => box.y >= y + h);
      const top = Math.min(...under.map((box) => box.y));
      // One of another height at its side may reach lower: nothing goes up over it.
      const reach = Math.max(
        ...all.filter((box) => !row.includes(box) && !under.includes(box)).map((b) => b.y + b.h),
      );
      const move = Math.max(rows - h, Math.min(0, reach - top));
      for (const box of row) box.h = rows;
      for (const box of under) box.y += move;
    }
  });
}

/** The widget in today's version of its type: the server converted it (`ViewWidget.converted`). */
export function convert(
  document: DocumentObject,
  id: string,
  converted: Readonly<Dict>,
): DocumentObject {
  return changed(document, id, (widget) => {
    // A part the conversion took away is not left behind.
    for (const part of ["data", "modelData", "interactions"]) delete widget[part];
    Object.assign(widget, structuredClone(converted));
  });
}

export function setTitle(document: DocumentObject, id: string, title: string): DocumentObject {
  return changed(document, id, (widget) => {
    if (title.trim() === "") delete widget.title;
    else widget.title = title;
  });
}

// ── Options ────────────────────────────────────────────────────────────────────────────

export const optionOf = (widget: Dict | null, option: string): unknown =>
  record(widget?.options)[option];

/** What an option is worth: what the page says or, if it does not say it, its factory value. */
export function worthOf(
  widget: Dict | null,
  panel: EditorPanel | null | undefined,
  option: string,
): unknown {
  const given = optionOf(widget, option);
  if (given !== undefined) return given;
  const placed = [
    ...(panel?.sections.flatMap(({ options }) => options) ?? []),
    ...(panel?.compare ?? []),
  ];
  const control = placed.find((one) => one.option === option)?.control;
  return control === undefined || !("fallback" in control) ? undefined : control.fallback;
}

/** An option with its value; that of the factory is not written, so that the document says only what was chosen. */
export function setOption(
  document: DocumentObject,
  id: string,
  option: string,
  value: unknown,
  fallback: unknown,
): DocumentObject {
  return changed(document, id, (widget) => {
    writeOption(widget, option, value, fallback);
  });
}

function writeOption(widget: Dict, option: string, value: unknown, fallback: unknown): void {
  const options = record(widget.options);
  if (same(value, fallback)) delete options[option];
  else options[option] = value;
  widget.options = options;
}

/** The value of a list by place: what the list does not say is that of the factory. */
export function placeValue(
  widget: Dict | null,
  option: string,
  index: number,
  item: PanelValueControl,
): unknown {
  return list(optionOf(widget, option))[index] ?? item.fallback;
}

/** A list by place without the ones at the end nobody chose. */
function upToChosen(values: readonly unknown[], item: PanelValueControl): unknown[] {
  const last = values.findLastIndex((value) => !same(value, item.fallback));
  return values.slice(0, last + 1);
}

/** That of one place of a list. The others keep theirs, and the list ends in the last one chosen. */
export function setPlaceValue(
  document: DocumentObject,
  id: string,
  option: string,
  index: number,
  value: unknown,
  item: PanelValueControl,
): DocumentObject {
  return changed(document, id, (widget) => {
    const values = [...list(optionOf(widget, option))];
    while (values.length <= index) values.push(item.fallback);
    values[index] = value;
    writeOption(widget, option, upToChosen(values, item), []);
  });
}

// ── What it reads ──────────────────────────────────────────────────────────────────────

/** A field of a slot. `fixed`: it comes from the code (a formula, a variable) and is not chosen here. */
export type BoundField =
  | { readonly kind: "column"; readonly column: string; readonly agg: Aggregation | null }
  | { readonly kind: "model"; readonly name: string }
  | { readonly kind: "fixed"; readonly name: string };

/** Whether the rows arrive joined. If not, they are drawn as they come and nothing is calculated. */
export function isGrouped(widget: Dict | null): boolean {
  const shape = record(record(widget?.data).shape);
  return shape.groupBy !== undefined || shape.measures !== undefined;
}

export function fieldsOf(widget: Dict | null, slot: string): readonly BoundField[] {
  if (isRecord(widget?.modelData)) {
    return list(record(widget.modelData.slots)[slot]).map((name) => ({
      kind: "model",
      name: String(name),
    }));
  }
  const data = record(widget?.data);
  const shape = record(data.shape);
  const grouped = isGrouped(widget);
  const calculated = list(shape.calculated).map((one) => record(one).name);
  return list(record(data.slots)[slot]).map((field): BoundField => {
    if (typeof field !== "string") return { kind: "fixed", name: String(record(field).name) };
    const measure = list(shape.measures)
      .map(record)
      .find((one) => one.name === field);
    if (measure && typeof measure.field === "string") {
      return { kind: "column", column: measure.field, agg: measure.agg as Aggregation };
    }
    const comes = grouped ? list(shape.groupBy).includes(field) : !calculated.includes(field);
    return comes ? { kind: "column", column: field, agg: null } : { kind: "fixed", name: field };
  });
}

/** Whether something of the result, besides the slots and the order, is calculated from that field. */
function calculatesWith(shape: Dict, compare: unknown, name: string): boolean {
  const against = record(record(compare).against);
  if (against.kind === "measure" && against.field === name) return true;
  const names = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(names);
    if (!isRecord(value)) return false;
    return Object.entries(value).some(([key, inner]) =>
      key === "field" || key === "numerator" || key === "denominator"
        ? inner === name
        : (value.kind === "measure" && key === "name" && inner === name) || names(inner),
    );
  };
  return names(shape.calculated);
}

/** The interactions and the options that named a field name the one that took its place. */
function renameIn(widget: Dict, before: string, after: string): void {
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const one of value) visit(one);
      return;
    }
    if (!isRecord(value)) return;
    if (value.field === before && (value.kind === "field" || value.kind === "point")) {
      value.field = after;
    }
    for (const inner of Object.values(value)) visit(inner);
  };
  visit(widget.options);
  for (const action of list(widget.interactions)) {
    const from = record(record(action).from);
    if (from.field === before) from.field = after;
    visit(record(action).pass);
  }
}

/** The order with each field by its new name (`null`: it is not there anymore), without repeating. */
function sortWith(sort: unknown, nameOf: (field: unknown) => unknown): Dict[] {
  const known = new Set<unknown>();
  return list(sort).flatMap((one) => {
    const field = nameOf(record(one).field);
    if (field === null || known.has(field)) return [];
    known.add(field);
    return [{ ...record(one), field }];
  });
}

/** Takes out of the shape what no slot shows anymore, and orders by what took its place. */
function release(widget: Dict, name: string, instead: string | null): void {
  const data = record(widget.data);
  const shape = record(data.shape);
  const shown = Object.values(record(data.slots)).some((fields) => list(fields).includes(name));
  if (shown || calculatesWith(shape, data.compare, name)) return;
  if (instead !== null) renameIn(widget, name, instead);
  if (Array.isArray(shape.sort)) {
    const sort = sortWith(shape.sort, (field) => (field === name ? instead : field));
    if (sort.length > 0) shape.sort = sort;
    else delete shape.sort;
  }
  for (const [key, keep] of [
    ["groupBy", (one: unknown) => one !== name],
    ["measures", (one: unknown) => record(one).name !== name],
  ] as const) {
    if (!Array.isArray(shape[key])) continue;
    const rest = shape[key].filter(keep);
    if (rest.length > 0) shape[key] = rest;
    else delete shape[key];
  }
}

/** The name with which a chosen field comes out of the shape, which is left asking for it. */
function outputFor(widget: Dict, pick: FieldPick, replaced: string | null): string {
  if (!isGrouped(widget)) return pick.column;
  const data = record(widget.data);
  const shape = record(data.shape);
  const groupBy = list(shape.groupBy);
  if (pick.agg === null) {
    if (!groupBy.includes(pick.column)) {
      // In the place of the one it replaces: the order of the groups is that of the rows.
      const at = groupBy.indexOf(replaced);
      groupBy.splice(at === -1 ? groupBy.length : at, 0, pick.column);
      shape.groupBy = groupBy;
    }
    return pick.column;
  }
  const measures = list(shape.measures).map(record);
  const known = measures.find((one) => one.field === pick.column && one.agg === pick.agg);
  if (known) return String(known.name);
  const taken = new Set(
    [
      ...groupBy,
      ...measures.map((m) => m.name),
      ...list(shape.calculated).map((c) => record(c).name),
    ].filter((name): name is string => typeof name === "string"),
  );
  const name = newMeasureName(pick.column, pick.agg, taken);
  const measure = { name, agg: pick.agg, field: pick.column };
  const at = measures.findIndex((one) => one.name === replaced);
  measures.splice(at === -1 ? measures.length : at, 0, measure);
  shape.measures = measures;
  return name;
}

/** Another column, or another calculation, in a place of a slot. One more, if the place is new. */
export function setField(
  document: DocumentObject,
  id: string,
  slot: string,
  index: number,
  pick: FieldPick,
): DocumentObject {
  return changed(document, id, (widget) => {
    const slots = record(record(widget.data).slots);
    const fields = [...list(slots[slot])];
    const before = fields[index];
    const replaced = typeof before === "string" ? before : null;
    const name = outputFor(widget, pick, replaced);
    fields[Math.min(index, fields.length)] = name;
    slots[slot] = fields;
    record(widget.data).slots = slots;
    if (replaced !== null && replaced !== name) release(widget, replaced, name);
  });
}

/** What is proposed for one more: a column that is not there yet or, if all are, another calculation. */
export function nextField(
  slot: EditorSlot,
  dataset: EditorDataset,
  fields: readonly BoundField[],
  grouped: boolean,
): FieldPick | null {
  if (fields.length >= slot.max) return null;
  const has = (column: string, agg?: Aggregation | null) =>
    fields.some(
      (f) => f.kind === "column" && f.column === column && (agg === undefined || f.agg === agg),
    );
  const columns = columnsFor(slot, dataset);
  const free = columns.find((column) => !has(column.name));
  if (!grouped) return free ? { column: free.name, agg: null } : null;
  if (free) return { column: free.name, agg: aggregationsFor(slot, free.type)[0] ?? null };
  for (const column of columns) {
    const agg = aggregationsFor(slot, column.type).find((one) => !has(column.name, one));
    if (agg !== undefined) return { column: column.name, agg };
  }
  return null;
}

/** The place of the first field of a list among those of all the lists. */
export const firstPlace = (widget: Dict | null, { before }: EditorSeries): number =>
  before.reduce((sum, slot) => sum + fieldsOf(widget, slot).length, 0);

/** What names one of them by its place, with the place it has now; `null`, it is not there. */
function renumber(widget: Dict, series: EditorSeries, to: (place: number) => number | null): void {
  for (const path of series.places) {
    const [option = "", , key = ""] = path.split(".");
    const items = list(optionOf(widget, option)).map(record);
    const left = items.flatMap((item) => {
      const place = to(Number(item[key] ?? 0));
      return place === null ? [] : [{ ...item, [key]: place }];
    });
    if (items.length > 0) writeOption(widget, option, left, []);
  }
}

/**
 * Makes room for one more at the end of a list: what names one of the next lists by its place says
 * the one after. It is asked before the field is there.
 */
export function makeRoomIn(
  document: DocumentObject,
  id: string,
  series: EditorSeries,
): DocumentObject {
  return changed(document, id, (widget) => {
    const end = firstPlace(widget, series) + fieldsOf(widget, series.slot).length;
    renumber(widget, series, (place) => (place >= end ? place + 1 : place));
  });
}

/**
 * Moves one of the fields configured one by one to another place, with everything that is its own.
 * The place says something: which one is drawn first, and which gray ones go with which.
 */
export function moveSeries(
  document: DocumentObject,
  id: string,
  series: EditorSeries,
  from: number,
  to: number,
): DocumentObject {
  const moved = (values: readonly unknown[]) => {
    const [one] = values.slice(from, from + 1);
    return values.toSpliced(from, 1).toSpliced(to, 0, one);
  };
  const placeAfter = (at: number) => {
    if (at === from) return to;
    if (from < at && at <= to) return at - 1;
    return to <= at && at < from ? at + 1 : at;
  };
  return changed(document, id, (widget) => {
    const bound = isRecord(widget.modelData) ? widget.modelData : record(widget.data);
    const slots = record(bound.slots);
    const count = list(slots[series.slot]).length;
    if (from === to || from < 0 || to < 0 || from >= count || to >= count) return;
    // What goes with each one by its place only moves if every one has its own.
    if (series.paired.some((slot) => ![0, count].includes(list(slots[slot]).length))) return;
    for (const { option, control } of series.options) {
      if (control.kind !== "values") continue;
      const { item } = control;
      const values = [...list(optionOf(widget, option))];
      while (values.length < count) values.push(item.fallback);
      writeOption(widget, option, upToChosen(moved(values), item), []);
    }
    const first = firstPlace(widget, series);
    renumber(widget, series, (place) => first + placeAfter(place - first));
    for (const slot of [series.slot, ...series.paired]) {
      if (list(slots[slot]).length > 0) slots[slot] = moved(list(slots[slot]));
    }
  });
}

/** Whether they can change places: what goes with them by place has to be complete. */
export function canMoveSeries(widget: Dict, series: EditorSeries): boolean {
  const count = fieldsOf(widget, series.slot).length;
  return (
    count > 1 && series.paired.every((slot) => [0, count].includes(fieldsOf(widget, slot).length))
  );
}

/**
 * Takes out one of the fields configured one by one, with everything that is only its own: its place
 * in each list, the field that goes with it in another slot, and what named it.
 */
export function removeSeries(
  document: DocumentObject,
  id: string,
  series: EditorSeries,
  index: number,
): DocumentObject {
  return changed(document, id, (widget) => {
    for (const { option, control } of series.options) {
      const values = list(optionOf(widget, option));
      if (index >= values.length || control.kind !== "values") continue;
      writeOption(widget, option, upToChosen(values.toSpliced(index, 1), control.item), []);
    }
    const gonePlace = firstPlace(widget, series) + index;
    // What was said of it says nothing of another one.
    renumber(widget, series, (place) =>
      place === gonePlace ? null : place > gonePlace ? place - 1 : place,
    );
    const bound = isRecord(widget.modelData) ? widget.modelData : record(widget.data);
    const slots = record(bound.slots);
    const gone: unknown[] = [];
    for (const slot of [series.slot, ...series.paired]) {
      const fields = [...list(slots[slot])];
      if (index >= fields.length) continue;
      gone.push(...fields.splice(index, 1));
      if (fields.length > 0) slots[slot] = fields;
      else delete slots[slot];
    }
    for (const name of gone) {
      if (typeof name !== "string") continue;
      if (isRecord(widget.modelData)) releaseMetric(widget.modelData, name);
      else release(widget, name, null);
    }
  });
}

// ── A model ────────────────────────────────────────────────────────────────────────────

/** A metric or a cut no slot shows anymore is not asked for, nor ordered by. */
function releaseMetric(modelData: Dict, name: string): void {
  if (Object.values(record(modelData.slots)).some((fields) => list(fields).includes(name))) return;
  const keep = (key: string, rest: unknown[]) => {
    if (rest.length > 0) modelData[key] = rest;
    else delete modelData[key];
  };
  keep(
    "measures",
    list(modelData.measures).filter((one) => one !== name),
  );
  keep(
    "by",
    list(modelData.by).filter((one) => record(one).dimension !== name),
  );
  keep(
    "sort",
    list(modelData.sort).filter((one) => record(one).field !== name),
  );
}

/**
 * What the widget asks its model, to choose something else. `null` if it asks for something the
 * person is not offered: it would be lost on writing it again.
 */
export function modelChoiceOf(widget: Dict | null, model: EditorModel | null): ModelChoice | null {
  if (model === null || !isRecord(widget?.modelData)) return null;
  const { slots, by, currency } = widget.modelData;
  const known = new Set(model.fields.map((field) => field.name));
  const picks = Object.fromEntries(
    Object.entries(record(slots)).map(([slot, names]) => [slot, list(names).map(String)]),
  );
  if (
    !Object.values(picks)
      .flat()
      .every((name) => known.has(name))
  )
    return null;
  const levels = Object.fromEntries(
    list(by)
      .map(record)
      .flatMap(({ dimension, level }) => (level === undefined ? [] : [[dimension, level]])),
  );
  return { model, picks, levels, currency: typeof currency === "string" ? currency : "" };
}

/** Another metric, another cut or how often, in a place of a slot. */
export function setModelField(
  document: DocumentObject,
  id: string,
  type: EditorWidgetType,
  choice: ModelChoice,
  slot: string,
  index: number,
  name: string,
  level?: string,
): DocumentObject {
  return changed(document, id, (widget) => {
    const before = record(widget.modelData);
    const names = [...(choice.picks[slot] ?? [])];
    const replaced = names[index];
    names[Math.min(index, names.length)] = name;
    const levels = level === undefined ? choice.levels : { ...choice.levels, [name]: level };
    const next = modelDataFor(
      type,
      { ...choice, picks: { ...choice.picks, [slot]: names }, levels },
      String(before.model),
    );
    const asked = new Set([...next.measures, ...(next.by ?? []).map((one) => one.dimension)]);
    const sort = sortWith(before.sort, (field) =>
      asked.has(String(field)) ? field : field === replaced ? name : null,
    );
    const { by: _by, currency: _currency, sort: _sort, ...rest } = before;
    widget.modelData = { ...rest, ...next, ...(sort.length > 0 ? { sort } : {}) };
    if (replaced !== undefined && replaced !== name && !asked.has(replaced)) {
      renameIn(widget, replaced, name);
    }
  });
}

/** How often a date of the model is cut, as it is asked today. */
export function levelIn(slot: EditorSlot, choice: ModelChoice, name: string): string {
  const field = choice.model.fields.find((one) => one.name === name);
  return field === undefined ? "" : levelOf(slot, field, choice.levels[name]);
}

export { nextModelPick };

// ── Comparison ─────────────────────────────────────────────────────────────────────────

export type Comparison = (typeof GALLERY_COMPARISONS)[number];

/** What it is compared with. `other`: with something that is only chosen in the code. */
export function comparisonOf(widget: Dict | null): Comparison | "other" | null {
  const { compare } = record(widget?.data);
  if (compare === undefined) return null;
  const { kind } = record(record(compare).against);
  return GALLERY_COMPARISONS.find((one) => one === kind) ?? "other";
}

/** The parameter whose period is compared, if there is a figure and a period to compare. */
export function comparedPeriod(
  type: EditorWidgetType,
  widget: Dict | null,
  dataset: EditorDataset | null,
): string | null {
  if (type.data?.compare !== true || dataset === null) return null;
  const { shape, compare } = record(widget?.data);
  if (record(shape).measures === undefined) return null;
  const periods = periodParameters(dataset);
  const chosen = periods.find((period) => period.name === record(compare).rangeParam);
  return (chosen ?? periods[0])?.name ?? null;
}

/** Compares with that period, or stops comparing. A period without a value takes one of the page. */
export function setComparison(
  document: DocumentObject,
  id: string,
  dataset: EditorDataset,
  against: Comparison | null,
  period: string,
): DocumentObject {
  return changed(document, id, (widget, page) => {
    const data = record(widget.data);
    if (against === null) {
      delete data.compare;
      return;
    }
    const { rangeParam: _rangeParam, ...before } = record(data.compare);
    const periods = periodParameters(dataset);
    data.compare = {
      ...before,
      against: { kind: against },
      ...(periods.length > 1 ? { rangeParam: period } : {}),
    };
    const parameter = periods.find((one) => one.name === period);
    const params = record(data.params);
    if (parameter && params[period] === undefined && !parameter.hasDefault) {
      const variables = record(page.variables);
      params[period] = { kind: "variable", name: parameterVariable(variables, parameter) };
      data.params = params;
      page.variables = variables;
    }
  });
}
