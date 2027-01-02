/**
 * What the panel changes of a widget of the page (ADR 0329). Each function gives the document with
 * that one change and leaves the rest as it was, without naming any type: where each thing goes comes
 * from what the type declares. Like the gallery, it writes the same document as whoever writes it by
 * hand, and whoever decides whether it is valid is the server.
 */
import type { PanelValueControl } from "@mixto/widgets";
import { columnRole } from "./column-use";
import { isRecord, toCurrentVersion } from "./document";
import {
  type Aggregation,
  aggregationsFor,
  columnsFor,
  type FieldPick,
  isBox,
  newMeasureName,
  unused,
} from "./insert-widget";
import type {
  DocumentObject,
  EditorAlongside,
  EditorDataset,
  EditorModel,
  EditorSeries,
  EditorSlot,
  EditorWidgetType,
} from "./model";
import { levelOf } from "./model-slots";
import { askedNames, type ModelChoice, modelDataFor, touchedKey } from "./model-widget";
import { pruneColumns } from "./own-columns";
import { settledSets } from "./sets-period";
import { canBring, isCompared, optionOf, widgetIn, worthOf } from "./widget-options";

export { canBring, isCompared, optionOf, widgetIn, worthOf };

type Dict = Record<string, unknown>;

const record = (value: unknown): Dict => (isRecord(value) ? value : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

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
function upToChosen(values: readonly unknown[], empty: unknown): unknown[] {
  const last = values.findLastIndex((value) => !same(value, empty));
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
    writeOption(widget, option, upToChosen(values, item.fallback), []);
  });
}

/** What is set of one field by its place, in a list where each one has several values. */
export const placeItem = (widget: Dict | null, option: string, index: number): Dict =>
  record(list(optionOf(widget, option))[index]);

/**
 * A value of one field, in a list where each one has several. Like an option, that of the factory is
 * not written.
 */
export function setPlaceItem(
  document: DocumentObject,
  id: string,
  option: string,
  index: number,
  key: string,
  value: unknown,
  fallback: unknown,
): DocumentObject {
  return changed(document, id, (widget) => {
    const items = [...list(optionOf(widget, option))];
    while (items.length <= index) items.push({});
    const { [key]: _before, ...item } = record(items[index]);
    items[index] = same(value, fallback) ? item : { ...item, [key]: value };
    writeOption(widget, option, upToChosen(items, {}), []);
  });
}

// ── What it reads ──────────────────────────────────────────────────────────────────────

/**
 * A field of a slot. `fixed`: it comes from the code (a formula) and is not chosen here. With
 * `chosen`, it is the one whoever reads the page chooses, with the variable of that name.
 */
export type BoundField =
  | { readonly kind: "column"; readonly column: string; readonly agg: Aggregation | null }
  | { readonly kind: "model"; readonly name: string }
  | { readonly kind: "fixed"; readonly name: string; readonly chosen?: true };

/** Whether the rows arrive joined. If not, they are drawn as they come and nothing is calculated. */
export function isGrouped(widget: Dict | null): boolean {
  const shape = record(record(widget?.data).shape);
  return shape.groupBy !== undefined || shape.measures !== undefined;
}

export function fieldsOf(widget: Dict | null, slot: string): readonly BoundField[] {
  if (isRecord(widget?.modelData)) {
    return list(record(widget.modelData.slots)[slot]).map((field) =>
      typeof field === "string"
        ? { kind: "model", name: field }
        : { kind: "fixed", name: String(record(field).name), chosen: true },
    );
  }
  const data = record(widget?.data);
  const shape = record(data.shape);
  const grouped = isGrouped(widget);
  const calculated = list(shape.calculated).map((one) => record(one).name);
  return list(record(data.slots)[slot]).map((field): BoundField => {
    if (typeof field !== "string") {
      return { kind: "fixed", name: String(record(field).name), chosen: true };
    }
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
  type: EditorWidgetType,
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
    followField(widget, type, slot, index, name);
    if (index >= fields.length) alongNew(widget, type, slot, fields.length);
    fields[Math.min(index, fields.length)] = name;
    slots[slot] = fields;
    record(widget.data).slots = slots;
    if (replaced !== null && replaced !== name) release(widget, replaced, name);
  });
}

/**
 * What is proposed for one more: a column that is not there yet or, if all are, another calculation.
 * One that would only be counted goes last: it is chosen on purpose.
 */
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
  const fitting = columnsFor(slot, dataset);
  const natural = fitting.filter((column) => slot.roles.includes(columnRole(column)));
  const columns = natural.length > 0 ? natural : fitting;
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

/**
 * What names a field by its place, with the place it has now; `null`, it is not there. One that is what
 * another field says of itself (`own`) stays, and stops naming the one that left.
 */
function renumber(
  widget: Dict,
  path: string,
  to: (place: number) => number | null,
  own = false,
): void {
  const [option = "", , key] = path.split(".");
  const given = optionOf(widget, option);
  // The option itself is the place: by which column the rows start sorted.
  if (key === undefined) {
    if (typeof given === "number") writeOption(widget, option, to(given), null);
    return;
  }
  const items = list(given).map(record);
  if (items.length === 0) return;
  const left = items.flatMap((item) => {
    if (item[key] === null || (own && item[key] === undefined)) return [item];
    const place = to(Number(item[key] ?? 0));
    if (place !== null) return [{ ...item, [key]: place }];
    const { [key]: _, ...rest } = item;
    return own ? [rest] : [];
  });
  writeOption(widget, option, left, []);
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
      const values = [...list(optionOf(widget, option))];
      if (control.kind === "items") {
        while (values.length < count) values.push({});
        writeOption(widget, option, upToChosen(moved(values), {}), []);
      } else if (control.kind === "values") {
        const { item } = control;
        while (values.length < count) values.push(item.fallback);
        writeOption(widget, option, upToChosen(moved(values), item.fallback), []);
      }
    }
    const first = firstPlace(widget, series);
    for (const path of series.places) {
      renumber(widget, path, (place) => first + placeAfter(place - first));
    }
    for (const { path, own } of series.named ?? []) renumber(widget, path, placeAfter, own);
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

/** The slots of the widget: those of its dataset or those of its model. */
const boundSlots = (widget: Dict): Dict =>
  record((isRecord(widget.modelData) ? widget.modelData : record(widget.data)).slots);

const alongsideOf = (type: EditorWidgetType, slot: string): EditorAlongside =>
  type.data?.slots.find((one) => one.name === slot)?.alongside ?? NOTHING_ALONGSIDE;
const NOTHING_ALONGSIDE: EditorAlongside = { slots: [], options: [], places: [] };

/** From which number an option that names fields by their place counts those of a slot. */
function placesFrom(type: EditorWidgetType, slots: Dict, slot: string, path: string): number {
  let from = 0;
  for (const { name, alongside } of type.data?.slots ?? []) {
    if (name === slot) return from;
    if (alongside?.places.includes(path)) from += list(slots[name]).length;
  }
  return from;
}

/**
 * Takes a field out of a slot, with everything that is only its own: its place in each list, the
 * field that goes with it in another slot, and what named it. The others keep what they had.
 */
export function removeField(
  document: DocumentObject,
  id: string,
  type: EditorWidgetType,
  slot: string,
  index: number,
): DocumentObject {
  return changed(document, id, (widget, page) => {
    const slots = boundSlots(widget);
    if (index < 0 || index >= list(slots[slot]).length) return;
    const along = alongsideOf(type, slot);
    for (const { option, empty } of along.options) {
      const values = list(optionOf(widget, option));
      if (index < values.length) {
        writeOption(widget, option, upToChosen(values.toSpliced(index, 1), empty), []);
      }
    }
    for (const path of along.places) {
      const gone = placesFrom(type, slots, slot, path) + index;
      const to = (place: number) => (place === gone ? null : place > gone ? place - 1 : place);
      renumber(widget, path, to, isOwn(type, path));
    }
    followField(widget, type, slot, index, null);
    const gone: unknown[] = [];
    for (const name of [slot, ...along.slots]) {
      const fields = [...list(slots[name])];
      if (index >= fields.length) continue;
      gone.push(...fields.splice(index, 1));
      if (fields.length > 0) slots[name] = fields;
      else delete slots[name];
    }
    for (const field of gone) {
      if (isRecord(widget.modelData)) {
        // With the place of a variable goes everything it could choose.
        const names = typeof field === "string" ? [field] : choicesOf(page, field);
        for (const name of names) releaseMetric(page, widget.modelData, name);
      } else if (typeof field === "string") release(widget, field, null);
    }
    // Without a figure there is nothing to compare: the page check rejects it.
    const data = record(widget.data);
    if (record(data.shape).measures === undefined) delete data.compare;
  });
}

/** Whether that option is what each field of some slot says of itself. */
const isOwn = (type: EditorWidgetType, path: string): boolean =>
  (type.data?.slots ?? []).some((one) =>
    one.alongside?.options.some(({ option }) => option === path.split(".")[0]),
  );

/**
 * The additional shapes that repeat a slot do what it did: the sparkline follows the same figure and
 * the total row adds up the same columns.
 */
function followField(
  widget: Dict,
  type: EditorWidgetType,
  slot: string,
  index: number,
  name: string | null,
): void {
  const data = record(widget.data);
  const { trend = null, totals = null } = type.data ?? {};
  const measures = list(record(data.shape).measures).map(record);
  const measure = measures.find((one) => one.name === name);
  // One written by hand may follow only the first ones: the rest have no place in it.
  if (trend?.source === slot && index <= list(extraSlots(data, trend.extra)[trend.values]).length) {
    followIn(data, trend, index, measure ?? null);
  }
  if (totals?.source === slot) {
    const before = list(record(data.slots)[slot])[index];
    const at = list(extraSlots(data, totals.extra)[totals.values]).indexOf(before);
    if (measure !== undefined || at !== -1) {
      followIn(data, totals, at === -1 ? Number.POSITIVE_INFINITY : at, measure ?? null);
    }
  }
}

const extraSlots = (data: Dict, extra: string): Dict =>
  record(record(record(data.extra)[extra]).slots);

/** Puts a measure in a place of an additional shape, or takes out the one there is. */
function followIn(
  data: Dict,
  into: { readonly extra: string; readonly values: string; readonly max: number },
  index: number,
  measure: Dict | null,
): void {
  const extra = record(record(data.extra)[into.extra]);
  const slots = record(extra.slots);
  const values = [...list(slots[into.values])];
  if (values.length === 0) return;
  const at = Math.min(index, values.length);
  const shape = record(extra.shape);
  const measures = list(shape.measures).map(record);
  if (measure === null) values.splice(at, 1);
  else if (at < into.max) {
    const known = measures.find((one) => one.agg === measure.agg && one.field === measure.field);
    const taken = new Set([...list(shape.groupBy), ...measures.map((one) => one.name)].map(String));
    const name = known?.name ?? unused(String(measure.name), taken);
    if (known === undefined) measures.push({ ...measure, name });
    values[at] = name;
  }
  if (values.length === 0) {
    const { [into.extra]: _, ...rest } = record(data.extra);
    if (Object.keys(rest).length > 0) data.extra = rest;
    else delete data.extra;
    return;
  }
  slots[into.values] = values;
  shape.measures = measures.filter((one) => values.includes(one.name));
}

/**
 * What goes by place with one more field, before it is there: each list that has to say something says
 * it, and what names one of the slots that go after says the next place.
 */
function alongNew(widget: Dict, type: EditorWidgetType, slot: string, index: number): void {
  const along = alongsideOf(type, slot);
  for (const path of along.places) {
    const at = placesFrom(type, boundSlots(widget), slot, path) + index;
    renumber(widget, path, (place) => (place >= at ? place + 1 : place), isOwn(type, path));
  }
  for (const { option, empty } of along.options) {
    const values = list(optionOf(widget, option));
    const last = values.at(-1);
    if (empty !== undefined || last === undefined || index < values.length) continue;
    writeOption(widget, option, [...values, structuredClone(last)], []);
  }
}

// ── A model ────────────────────────────────────────────────────────────────────────────

/** What the variable of a place can choose (ADR 0438); nothing if the place names what it shows. */
function choicesOf(page: Dict | null, field: unknown): readonly string[] {
  if (!isRecord(field) || field.kind !== "variable") return [];
  const variable = record(record(page?.variables)[String(field.name)]);
  return list(variable.choices).map((one) => String(record(one).field));
}

/** A metric or a cut no slot shows anymore is not asked for, nor ordered by. */
function releaseMetric(page: Dict, modelData: Dict, name: string): void {
  const shown = Object.values(record(modelData.slots)).flatMap(list);
  if (shown.some((one) => one === name || choicesOf(page, one).includes(name))) return;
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
    list(modelData.sort).filter((one) => {
      const { field } = record(one);
      return field !== name && isShown(shown, field);
    }),
  );
  // Without a figure there is nothing to compare: the page check rejects it.
  if (list(modelData.measures).length === 0 || comparedWith(modelData) === name) {
    delete modelData.compare;
  }
  pruneColumns(modelData);
}

/** An order by what a variable chooses goes with the place of that variable. */
const isShown = (shown: readonly unknown[], field: unknown): boolean =>
  !isRecord(field) || shown.some((one) => record(one).name === field.name);

/** The other measure it is compared with, which is written in the code. */
function comparedWith(modelData: Dict): unknown {
  const { kind, field } = record(record(modelData.compare).against);
  return kind === "measure" ? field : undefined;
}

/**
 * Writes the question again with what is chosen: what it filters by stays, and it is ordered by what
 * it still asks. A column the model does not declare belongs to today's page (ADR 0368).
 */
export function writeQuestion(
  page: Dict,
  widget: Dict,
  asked: ReturnType<typeof modelDataFor>,
  sort: readonly unknown[],
): void {
  const { by: _by, currency: _currency, sort: _sort, columns, ...rest } = record(widget.modelData);
  const all = { ...record(columns), ...record("columns" in asked ? asked.columns : undefined) };
  const next: Dict = { ...rest, ...asked, ...(sort.length > 0 ? { sort } : {}), columns: all };
  // What a metric needs to say anything is only put where nothing was chosen.
  if (rest.compare !== undefined) next.compare = rest.compare;
  const other = comparedWith(next);
  if (other !== undefined && !list(next.measures).includes(other)) delete next.compare;
  pruneColumns(next);
  if (next.columns !== undefined || next.compare !== undefined) toCurrentVersion(page);
  widget.modelData = next;
}

/** What a place has, as it is chosen: a name of the model, or the key of its variable. */
export const pickIn = (field: unknown): string =>
  isRecord(field) ? touchedKey(String(field.name)) : String(field);

/**
 * What the widget asks its model, to choose something else. `null` if it asks for something the
 * person is not offered: it would be lost on writing it again. The page says what its variables can
 * choose.
 */
export function modelChoiceOf(
  page: Dict | null,
  widget: Dict | null,
  model: EditorModel | null,
): ModelChoice | null {
  if (model === null || !isRecord(widget?.modelData)) return null;
  const { slots, by, currency } = widget.modelData;
  const known = new Set(model.fields.map((field) => field.name));
  const picks = Object.fromEntries(
    Object.entries(record(slots)).map(([slot, fields]) => [slot, list(fields).map(pickIn)]),
  );
  const variables = Object.values(record(slots)).flatMap(list).filter(isRecord);
  const touched = Object.fromEntries(
    variables.map((one) => [String(one.name), choicesOf(page, one)]),
  );
  const choice = {
    model,
    picks,
    levels: {},
    currency: typeof currency === "string" ? currency : "",
    ...(variables.length === 0 ? {} : { touched }),
  };
  if (![...askedNames(choice)].every((name) => known.has(name))) return null;
  const levels = Object.fromEntries(
    list(by)
      .map(record)
      .flatMap(({ dimension, level }) => (level === undefined ? [] : [[dimension, level]])),
  );
  return { ...choice, levels };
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
  return changed(document, id, (widget, page) => {
    const before = record(widget.modelData);
    const names = [...(choice.picks[slot] ?? [])];
    const replaced = names[index];
    names[Math.min(index, names.length)] = name;
    const levels = level === undefined ? choice.levels : { ...choice.levels, [name]: level };
    if (replaced === undefined) alongNew(widget, type, slot, names.length - 1);
    const next = modelDataFor(
      type,
      { ...choice, picks: { ...choice.picks, [slot]: names }, levels },
      String(before.model),
    );
    const asked = new Set([...next.measures, ...(next.by ?? []).map((one) => one.dimension)]);
    const shown = Object.values(next.slots).flat();
    const sort = sortWith(before.sort, (field) => {
      if (isRecord(field)) return isShown(shown, field) ? field : null;
      return asked.has(String(field)) ? field : field === replaced ? name : null;
    });
    writeQuestion(page, widget, next, sort);
    widget.modelData = settledSets(page, id, record(widget.modelData), choice.model);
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
