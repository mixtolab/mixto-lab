/**
 * Add a widget from the gallery: it builds its part of the document from what its type declares
 * (ADR 0157) and from what the person chose, without naming any type. The result is text that can
 * go on being edited; whoever decides whether it is valid is the server validation.
 */

import { type DatasetColumnType, PAGE_GRID_COLUMNS, type PageVariableType } from "@mixto/core";
import type { WrittenNumbers } from "@mixto/core/format";
import {
  type Aggregation,
  aggregationsFor,
  type EditorColumn,
  isDate,
  isDeclaredMeasure,
  isNumeric,
  namesFirst,
  usualCalculation,
} from "./column-use";
import { isRecord, nameFrom, toCurrentVersion } from "./document";
import { connectAdded, type FilterCatalog, filtersColumn, parameterDefault } from "./filters";
import type {
  DocumentObject,
  EditorBox,
  EditorDataset,
  EditorModel,
  EditorParameter,
  EditorSlot,
  EditorWidgetType,
} from "./model";
import { startsWith } from "./model-slots";
import { type ModelChoice, modelDataFor, startingLookBack } from "./model-widget";
import { withAsked } from "./option-shapes";
import { starterOptions } from "./starter";
import { boundOf } from "./widget-options";

export type { Aggregation, EditorColumn };
export { aggregationsFor };

/** The value of an option asked on adding. */
export type AskedValue = string | boolean;

/** A field chosen for a slot. Empty `agg`: it enters as a grouping, without adding. */
export interface FieldPick {
  readonly column: string;
  readonly agg: Aggregation | null;
  /**
   * What was chosen only for this field (`list.*.key`): it travels with it if others are removed.
   */
  readonly options?: Readonly<Record<string, AskedValue>>;
}

export interface WidgetChoice {
  readonly title: string;
  readonly dataset: EditorDataset | null;
  readonly fields: Readonly<Record<string, readonly FieldPick[]>>;
  /** The type name in the person's language: the starting text of whatever requires one. */
  readonly typeName: string;
  /** The value, already read, of each parameter that asks for it (`pendingParameters`). */
  readonly values?: Readonly<Record<string, unknown>>;
  /** The widget asks a model instead of reading a dataset: then `dataset` is `null`. */
  readonly model?: ModelChoice | undefined;
  /** What it is compared with and which period parameter is shifted (ADR 0264). */
  readonly compare?: CompareChoice | undefined;
  /** The date column the sparkline is drawn by. */
  readonly trend?: string | undefined;
  /** What was chosen of the widget options asked on adding, by their path. */
  readonly asked?: Readonly<Record<string, AskedValue>>;
  /** The column a control without data of its own filters (a date range). */
  readonly filters?: { readonly dataset: EditorDataset; readonly column: string } | undefined;
  /** A control that says which set of that model is looked at (ADR 0432), instead of filtering a column. */
  readonly sets?: EditorModel | undefined;
  /** The area in sight of a container of the page: what is added goes where one is looking. */
  readonly inside?: Inside | null | undefined;
}

/** Whether a control can offer what the page writes: the sets of a model. */
export const offersChoices = (type: EditorWidgetType): boolean =>
  type.category === "controls" && type.writes.includes("choice");

/**
 * The column types a control without data of its own can be asked to filter: empty for the rest. It
 * is asked of those that write a date, which have no options to take from a column.
 */
export function askedColumnTypes(type: EditorWidgetType): readonly DatasetColumnType[] {
  if (type.category !== "controls" || type.data !== null) return [];
  return type.writes.some((t) => t === "date" || t === "date_range") ? ["date", "datetime"] : [];
}

/** The periods the gallery knows how to compare against without asking anything else. */
export const GALLERY_COMPARISONS = ["previous_period", "previous_year"] as const;

export interface CompareChoice {
  readonly against: (typeof GALLERY_COMPARISONS)[number];
  readonly rangeParam: string;
}

/** The dataset parameters that say a period: only with one is there something to compare with. */
export function periodParameters(dataset: EditorDataset): readonly EditorParameter[] {
  return dataset.parameters.filter((parameter) => parameter.type === "date_range");
}

/** The columns by which something can be followed over time: dates without time. */
export function trendColumns(dataset: EditorDataset) {
  return dataset.columns.filter((column) => column.type === "date" && column.hidden !== true);
}

/** Whether a slot accepts a column. One kept from everyone draws nothing, so none does. */
export const fitsSlot = (slot: EditorSlot, column: EditorColumn): boolean =>
  column.hidden !== true && aggregationsFor(slot, column.type).length > 0;

/** The dataset columns a slot accepts. */
export function columnsFor(slot: EditorSlot, dataset: EditorDataset) {
  return dataset.columns.filter((column) => fitsSlot(slot, column));
}

/**
 * The same columns, with the date a period of the dataset moves (ADR 0176) before its other dates: two
 * periods are only compared by that one, and with another the page cannot be published.
 */
function movedDatesFirst(columns: readonly EditorColumn[], dataset: EditorDataset) {
  const moved = new Set(periodParameters(dataset).map((parameter) => parameter.column));
  const dates = columns.filter(isDate);
  const ordered = [
    ...dates.filter((c) => moved.has(c.name)),
    ...dates.filter((c) => !moved.has(c.name)),
  ];
  return columns.map((column) => (isDate(column) ? (ordered.shift() ?? column) : column));
}

/** The columns that can be proposed for a slot without asking, the preferred first. */
function proposable(slot: EditorSlot, dataset: EditorDataset): readonly EditorColumn[] {
  const columns = movedDatesFirst(columnsFor(slot, dataset), dataset);
  const categories = namesFirst(
    slot,
    columns.filter((c) => !isNumeric(c)),
    isDate,
  );
  const measures = columns.filter(isDeclaredMeasure);
  if (!slot.roles.includes("measure")) {
    // A number groups only if the dataset says it is a dimension, and after what is not a number.
    return [...categories, ...columns.filter((c) => isNumeric(c) && c.role === "dimension")];
  }
  if (!slot.roles.includes("dimension")) return measures;
  return columns.filter((c) => categories.includes(c) || measures.includes(c));
}

/**
 * The field proposed for a slot: the first column that can be proposed and is not there yet. `null`
 * when the dataset does not say which one serves: then the person is asked. Always, in a slot that
 * says what another is looked at against: which figure is the goal of another is not to be guessed,
 * and with a single one it would be that same one.
 */
export function nextPick(
  slot: EditorSlot,
  dataset: EditorDataset,
  picks: readonly FieldPick[],
): FieldPick | null {
  if (slot.goalOf !== undefined) return null;
  const columns = proposable(slot, dataset);
  const column = columns.find((c) => !picks.some((p) => p.column === c.name)) ?? columns[0];
  return column ? pickOf(slot, column) : null;
}

/** A column as it enters a slot: added up only if the slot or the dataset asks for it. */
export function pickOf(slot: EditorSlot, column: EditorColumn): FieldPick {
  const options = aggregationsFor(slot, column.type);
  const group = options.includes(null) && !isDeclaredMeasure(column);
  const usual = usualCalculation(column);
  return {
    column: column.name,
    agg: group ? null : options.includes(usual) ? usual : (options[0] ?? null),
  };
}

/**
 * What is proposed on choosing a dataset. A table starts showing the rows as they are, with all the
 * columns that fit in it; the rest, with one field in each slot it cannot be without or asks to start with. The options of a
 * control start with what is not a date: a date is chosen with a period, and one picked from a list
 * cuts the period compared.
 */
export function initialPicks(
  type: EditorWidgetType,
  dataset: EditorDataset,
): Record<string, FieldPick[]> {
  const out: Record<string, FieldPick[]> = {};
  const { columns } = dataset;
  const source =
    type.category === "controls"
      ? { ...dataset, columns: [...columns.filter((c) => !isDate(c)), ...columns.filter(isDate)] }
      : dataset;
  for (const slot of type.data?.slots ?? []) {
    if (startsWith(slot) === 0) continue;
    if (type.category === "tables" && slot.roles.includes("dimension") && slot.max > 1) {
      const rows = columnsFor(slot, dataset)
        .filter((c) => aggregationsFor(slot, c.type).includes(null))
        .slice(0, slot.max)
        .map((c) => ({ column: c.name, agg: null }));
      if (rows.length >= slot.min) {
        out[slot.name] = rows;
        continue;
      }
    }
    const first = nextPick(slot, source, []);
    if (first) out[slot.name] = [first];
  }
  return out;
}

/** The required slots that do not yet have the fields they ask for. */
export function missingSlots(type: EditorWidgetType, choice: WidgetChoice): readonly EditorSlot[] {
  if (type.data === null) return [];
  const picked = Object.values(choice.fields).some((list) => list.length > 0);
  if (!type.data.required && !picked) return [];
  return type.data.slots.filter((slot) => (choice.fields[slot.name]?.length ?? 0) < slot.min);
}

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

export function unused(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const next = `${base.slice(0, 36)}_${n}`;
    if (!taken.has(next)) return next;
  }
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const isBox = (value: unknown): value is Box =>
  isRecord(value) && ["x", "y", "w", "h"].every((k) => typeof value[k] === "number");

/**
 * Where a new piece goes without leaving gaps: each row adds up to the grid width and its pieces
 * have the same height. It takes what is left over of the last row; if that row is split into equal
 * parts and its height resembles what the new one asks (at most one row of difference), it is split
 * again with it, without going below its recommended width; if not, it opens a whole row. On
 * splitting, it changes the boxes it receives; those of `whole` are never narrowed.
 */
export function placeBox(
  taken: readonly Box[],
  size: EditorBox,
  min: EditorBox,
  whole: ReadonlySet<Box> = new Set(),
): Box {
  const h = Math.max(size.h, 1);
  const bottom = taken.reduce((max, b) => Math.max(max, b.y + b.h), 0);
  const fresh = { x: 0, y: bottom, w: PAGE_GRID_COLUMNS, h };
  const top = Math.min(...taken.filter((b) => b.y + b.h === bottom).map((b) => b.y));
  const row = taken.filter((b) => b.y + b.h > top).sort((a, b) => a.x - b.x);
  const first = row[0];
  if (!first || row.some((b) => b.y !== first.y || b.h !== first.h)) return fresh;
  let used = 0;
  for (const box of row) {
    if (box.x !== used) return fresh;
    used += box.w;
  }
  const left = PAGE_GRID_COLUMNS - used;
  if (left > 0) {
    return left >= min.w && first.h >= min.h ? { x: used, y: first.y, w: left, h: first.h } : fresh;
  }
  const share = PAGE_GRID_COLUMNS / (row.length + 1);
  const even = first.h >= min.h && Math.abs(first.h - h) <= 1 && row.every((b) => b.w === first.w);
  if (!even || !Number.isInteger(share) || share < size.w) return fresh;
  if (row.some((box) => whole.has(box))) return fresh;
  row.forEach((box, index) => {
    box.x = index * share;
    box.w = share;
  });
  return { x: row.length * share, y: first.y, w: share, h: first.h };
}

export type Inside = { readonly widget: string; readonly area: string };

/**
 * Where a new filter goes: the page's first filter bar (ADR 0296), known by what its type
 * declares: a control with an area for others. A container never goes into one.
 */
function filterRowFor(
  widgets: readonly unknown[],
  type: EditorWidgetType,
  types: readonly EditorWidgetType[],
): Inside | null {
  if (type.category !== "controls" || type.areas) return null;
  for (const widget of widgets) {
    const { id, type: name } = record(widget);
    const bar = types.find((t) => t.type === name && t.category === "controls");
    const area = bar?.areas?.[0];
    if (area !== undefined && typeof id === "string") return { widget: id, area };
  }
  return null;
}

export function layoutFor(
  widgets: readonly unknown[],
  type: EditorWidgetType,
  inside: Inside | null = null,
  /** Those of the page: what holds others is not narrowed to put something beside it. */
  types: readonly EditorWidgetType[] = [],
) {
  const holds = (widget: unknown) => {
    const found = types.find((one) => one.type === record(widget).type);
    return Boolean(found?.areas || found?.areasFrom);
  };
  const place = (breakpoint: "phone" | "tablet" | "desktop") => {
    const whole = new Set<Box>();
    const taken = widgets.flatMap((widget) => {
      const layout = record(record(widget).layout);
      const box = layout[breakpoint];
      // Those of a container have their own grid.
      const parent = layout.parent === undefined ? null : record(layout.parent);
      const beside =
        inside === null
          ? parent === null
          : parent?.widget === inside.widget && parent.area === inside.area;
      if (!beside || !isBox(box)) return [];
      if (holds(widget)) whole.add(box);
      return [box];
    });
    return placeBox(taken, type.sizes[breakpoint], type.minSizes[breakpoint], whole);
  };
  return {
    phone: place("phone"),
    tablet: place("tablet"),
    desktop: place("desktop"),
    ...(inside === null ? {} : { parent: inside }),
  };
}

/**
 * The alias of a dataset or a model on the page: the one it already has, or a new one by its name.
 */
export function aliasOf(
  declared: Record<string, unknown>,
  source: Pick<EditorDataset | EditorModel, "id" | "name">,
  fallback: string,
): string {
  const found = Object.entries(declared).find(
    ([, d]) => String(record(d).id).toLowerCase() === source.id.toLowerCase(),
  );
  if (found) return found[0];
  const alias = unused(nameFrom(source.name, fallback), new Set(Object.keys(declared)));
  declared[alias] = { id: source.id };
  return alias;
}

const isPeriod = (parameter: EditorParameter) =>
  parameter.type === "date" || parameter.type === "date_range";

/**
 * The page variable that already serves a parameter. A period serves all that ask for one (the page
 * is filtered by a single one); the rest, only the one of its same name: two different texts do not
 * share a value.
 */
function variableFor(
  variables: Record<string, unknown>,
  parameter: EditorParameter,
): string | undefined {
  const fits = (name: string) => {
    const found = record(variables[name]);
    return (
      found.type === parameter.type &&
      (parameter.type !== "list" || found.itemType === (parameter.itemType ?? "text"))
    );
  };
  const own = nameFrom(parameter.name, "value");
  if (fits(own)) return own;
  return isPeriod(parameter) ? Object.keys(variables).find(fits) : undefined;
}

/**
 * The parameters whose value has to be asked: required, without a value in the dataset and without
 * a page variable that already brings one. Without it, the widget would always fail. Periods start
 * with a relative one.
 */
export function pendingParameters(
  variables: unknown,
  dataset: EditorDataset,
  /** Those a control of the page already fills (`suppliedParameters`). */
  supplied: readonly string[] = [],
): readonly EditorParameter[] {
  const known = record(variables);
  return dataset.parameters.filter((parameter) => {
    if (!parameter.needsValue || isPeriod(parameter)) return false;
    if (supplied.includes(parameter.name)) return false;
    const name = variableFor(known, parameter);
    const value = name === undefined ? null : record(known[name]).default;
    return value === null || value === undefined;
  });
}

/**
 * The value typed for a parameter, in its type; `undefined` if not valid. Numbers are read as the
 * workspace writes them (ADR 0229).
 */
export function parameterInput(
  parameter: EditorParameter,
  written: string,
  numbers: WrittenNumbers,
): unknown {
  const text = written.trim();
  if (text === "") return undefined;
  const number = (part: string) => numbers.read(part) ?? undefined;
  if (parameter.type === "text") return text;
  if (parameter.type === "number") return number(text);
  if (parameter.type === "boolean") {
    return text === "true" ? true : text === "false" ? false : undefined;
  }
  if (parameter.type === "choice") {
    return parameter.choices.some((c) => c.value === written) ? written : undefined;
  }
  const items = text
    .split(listSeparator(parameter, numbers))
    .map((part) => part.trim())
    .filter((part) => part !== "");
  const values = parameter.itemType === "number" ? items.map(number) : items;
  return values.length > 0 && values.every((v) => v !== undefined) ? values : undefined;
}

/**
 * What a list is separated with: one of numbers cannot use the comma if it is that of the decimals.
 */
export function listSeparator(parameter: EditorParameter, numbers: WrittenNumbers): "," | ";" {
  return parameter.itemType === "number" && numbers.decimal === "," ? ";" : ",";
}

/**
 * The page variable a parameter reads, which is created if there is none. Without `value`, it starts
 * with the usual one of its type.
 */
export function parameterVariable(
  variables: Record<string, unknown>,
  parameter: EditorParameter,
  value?: unknown,
): string {
  const found = variableFor(variables, parameter);
  if (found === undefined) {
    const name = unused(nameFrom(parameter.name, "value"), new Set(Object.keys(variables)));
    variables[name] = {
      type: parameter.type,
      ...(parameter.type === "list" ? { itemType: parameter.itemType ?? "text" } : {}),
      default: value ?? parameterDefault(parameter),
    };
    return name;
  }
  // One that a control added earlier writes starts empty: without a value the widget would fail.
  const known = record(variables[found]);
  const start = value ?? parameterDefault(parameter);
  if (start !== null && (known.default === null || known.default === undefined)) {
    variables[found] = { ...known, default: start };
  }
  return found;
}

/**
 * The parameters the dataset requires: each one reads a page variable, which is created if missing.
 * The period being compared too, if the dataset brings none: without a period there is nothing to
 * compare against.
 */
function parameterValues(
  variables: Record<string, unknown>,
  dataset: EditorDataset,
  given: Readonly<Record<string, unknown>>,
  compared: string | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const parameter of dataset.parameters) {
    if (!parameter.needsValue && !(parameter.name === compared && !parameter.hasDefault)) continue;
    const name = parameterVariable(variables, parameter, given[parameter.name]);
    out[parameter.name] = { kind: "variable", name };
  }
  return out;
}

/** Types whose variable means the same wherever it is used: a page is looked at by one period. */
const SHARED_TYPES: readonly string[] = ["date", "date_range", "comparison", "granularity"];

/** The variables that the page's controls already write. */
function writtenVariables(widgets: readonly unknown[]): ReadonlySet<string> {
  return new Set(
    widgets.flatMap((widget) => {
      const { interactions } = record(widget);
      return (Array.isArray(interactions) ? interactions : []).flatMap((one) => {
        const { action, variable, from } = record(one);
        return action === "set_variable" && from === undefined ? [String(variable)] : [];
      });
    }),
  );
}

/**
 * Of the types a control writes, the one that fits the column it filters: a number for a column of
 * numbers, yes or no for one of those. Without a column, its first one.
 */
function writtenType(
  writes: readonly PageVariableType[],
  column: DatasetColumnType | undefined,
): PageVariableType | undefined {
  // A field variable asks for its candidates: the person types it.
  const types = writes.filter((t) => t !== "field");
  if (column === undefined) return types[0];
  const exact = types.find(
    (t) => (t === "number" || t === "boolean") && filtersColumn({ type: t }, column),
  );
  // For any other column, plain text: it is also what a text parameter asks for.
  return exact ?? (types.includes("text") ? "text" : types[0]);
}

/**
 * The variable a control writes. One already on the page serves if no other control writes it and it
 * is of the same place: the period or the comparison, or the parameter of the same name as the
 * column. Otherwise it is new: two controls never share a value without saying so.
 */
function controlVariable(
  widgets: readonly unknown[],
  variables: Record<string, unknown>,
  writes: readonly PageVariableType[],
  base: string,
  label: string,
  column: { readonly name: string; readonly type: DatasetColumnType } | undefined,
): string | null {
  const written = writtenVariables(widgets);
  const type = writtenType(writes, column?.type);
  const found = Object.keys(variables).find((name) => {
    const variable = record(variables[name]);
    const kind = String(variable.type);
    if (written.has(name) || !(writes as readonly string[]).includes(kind)) return false;
    if (column === undefined || SHARED_TYPES.includes(kind)) return true;
    return name === nameFrom(column.name, "value") && filtersColumn(variable, column.type);
  });
  if (found !== undefined) {
    // One created for a parameter has no name for the reader: the control gives it its own.
    const variable = record(variables[found]);
    if (label !== "" && variable.label === undefined) {
      variables[found] = { ...variable, label: label.slice(0, 80) };
    }
    return found;
  }
  if (type === undefined) return null;
  const name = unused(base, new Set(Object.keys(variables)));
  const numeric = column !== undefined && filtersColumn({ type: "number" }, column.type);
  variables[name] = {
    type,
    ...(label === "" ? {} : { label: label.slice(0, 80) }),
    ...(type === "list" ? { itemType: numeric ? "number" : "text" } : {}),
    default: null,
  };
  return name;
}

/** What a new measure is called. A sum, like its column: that name is what some widgets show. */
export const newMeasureName = (
  column: string,
  agg: Aggregation,
  taken: ReadonlySet<string>,
): string => unused(nameFrom(agg === "sum" ? column : `${agg}_${column}`, agg), taken);
/** The variable of a control that offers the sets of a model, with each one's name for whoever reads. */
function setsVariable(
  variables: Record<string, unknown>,
  base: string,
  label: string,
  { sets = [] }: EditorModel,
): string {
  const name = unused(base, new Set(Object.keys(variables)));
  variables[name] = {
    type: "choice",
    ...(label === "" ? {} : { label: label.slice(0, 80) }),
    choices: sets.map((one) => ({ value: one.name, label: one.label.slice(0, 80) })),
    // All of it until somebody chooses: adding the control does not change any figure.
    default: null,
  };
  return name;
}

/**
 * The comparison a new comparison variable starts with: the one the page's widgets already have, so
 * that adding the control does not change any figure.
 */
function startingComparison(widgets: readonly unknown[]): unknown {
  for (const widget of widgets) {
    const against = record(record(boundOf(record(widget)).compare).against);
    if (against.kind !== undefined && against.kind !== "measure" && against.kind !== "variable") {
      return against;
    }
  }
  return { kind: "previous_period" };
}

/** The column the control filters: the one asked, or that of its options. */
function filteredColumn(choice: WidgetChoice) {
  const dataset = choice.filters?.dataset ?? choice.dataset;
  const name = choice.filters?.column ?? choice.fields.value?.[0]?.column;
  const column = dataset?.columns.find((c) => c.name === name);
  return dataset && column ? { dataset, column } : null;
}

/** Those that return variables to the page value return those of all its controls. */
function clearingAll(
  widgets: readonly unknown[],
  types: readonly EditorWidgetType[],
): readonly unknown[] {
  const variables = [...writtenVariables(widgets)];
  if (variables.length === 0) return widgets;
  return widgets.map((widget) => {
    const own = record(widget);
    if (!types.some((t) => t.type === own.type && t.clears === true)) return widget;
    const interactions = Array.isArray(own.interactions) ? own.interactions : [];
    const others = interactions.filter((one) => record(one).action !== "clear_variables");
    return {
      ...own,
      interactions: [...others, { on: "clear", action: "clear_variables", variables }],
    };
  });
}

function dataFor(
  type: EditorWidgetType,
  choice: WidgetChoice,
  alias: string,
  params: Record<string, unknown>,
) {
  const slots: Record<string, string[]> = {};
  const groupBy: string[] = [];
  const measures: { name: string; agg: Aggregation; field: string }[] = [];
  // Only the grouping columns come out of the shape under their own name: a column that is only
  // summed leaves its name free for the sum.
  const taken = new Set(
    Object.values(choice.fields).flatMap((picks) =>
      picks.flatMap((p) => (p.agg === null ? [p.column] : [])),
    ),
  );
  const measureName = (column: string, agg: Aggregation) => {
    const known = measures.find((m) => m.field === column && m.agg === agg);
    if (known) return known.name;
    const name = newMeasureName(column, agg, taken);
    taken.add(name);
    measures.push({ name, agg, field: column });
    return name;
  };
  for (const slot of type.data?.slots ?? []) {
    const picks = choice.fields[slot.name] ?? [];
    if (picks.length === 0) continue;
    slots[slot.name] = picks.map((pick) => {
      if (pick.agg !== null) return measureName(pick.column, pick.agg);
      if (!groupBy.includes(pick.column)) groupBy.push(pick.column);
      return pick.column;
    });
  }
  // Without measures, a table shows the rows as they are; the rest groups so as not to repeat.
  const group = groupBy.length > 0 && (measures.length > 0 || type.category !== "tables");
  const shape = {
    ...(group ? { groupBy } : {}),
    ...(measures.length > 0 ? { measures } : {}),
  };
  // Without measures there is no figure to compare (the page check rejects it).
  const compare = measures.length === 0 ? null : compareFor(type, choice);
  const extra = {
    ...trendFor(type, choice, slots, measures),
    ...(group ? totalsFor(type, slots, measures) : {}),
  };
  return {
    dataset: alias,
    params,
    ...(Object.keys(shape).length > 0 ? { shape } : {}),
    slots,
    ...(compare === null ? {} : { compare }),
    ...(Object.keys(extra).length === 0 ? {} : { extra }),
  };
}

/**
 * The chosen comparison, if the type knows how to show it and the dataset has that period. It stops at
 * the same point, like every one the editor starts: a page does not compare half a month with a whole
 * one in some widgets and not in others.
 */
function compareFor(type: EditorWidgetType, choice: WidgetChoice) {
  const { compare, dataset } = choice;
  if (type.data?.compare !== true || compare === undefined || dataset === null) return null;
  const periods = periodParameters(dataset);
  if (!periods.some((p) => p.name === compare.rangeParam)) return null;
  return {
    against: { kind: compare.against },
    until: "same_point",
    // With a single period there is no need to say which (the document reads better that way).
    ...(periods.length > 1 ? { rangeParam: compare.rangeParam } : {}),
  };
}

/**
 * The total of the chosen measures, with the name of their columns. Only with groups: without them
 * the total would be the same row, and with the rows as they are there is no way to know what can
 * be summed.
 */
export function totalsFor(
  type: EditorWidgetType,
  slots: Readonly<Record<string, readonly string[]>>,
  measures: readonly { name: string; agg: Aggregation; field: string }[],
) {
  const totals = type.data?.totals;
  if (!totals) return {};
  const shown = new Set(slots[totals.source] ?? []);
  const summed = measures.filter((m) => shown.has(m.name)).slice(0, totals.max);
  if (summed.length === 0) return {};
  return {
    [totals.extra]: {
      shape: { measures: summed },
      slots: { [totals.values]: summed.map((m) => m.name) },
    },
  };
}

/** The shape that follows the chosen measures over time, by the date column that was asked. */
export function trendFor(
  type: EditorWidgetType,
  choice: WidgetChoice,
  slots: Readonly<Record<string, readonly string[]>>,
  measures: readonly { name: string; agg: Aggregation; field: string }[],
) {
  const trend = type.data?.trend;
  const column = choice.trend;
  if (!trend || column === undefined || choice.dataset === null) return null;
  if (!trendColumns(choice.dataset).some((c) => c.name === column)) return null;
  const followed = (slots[trend.source] ?? [])
    .slice(0, trend.max)
    .flatMap((name) => measures.find((m) => m.name === name) ?? []);
  // One position per indicator: if any is not a measure, there is no way to pair them.
  if (
    followed.length === 0 ||
    followed.length !== Math.min(slots[trend.source]?.length ?? 0, trend.max)
  ) {
    return null;
  }
  const unique = [...new Map(followed.map((m) => [m.name, m])).values()];
  return {
    [trend.extra]: {
      shape: { groupBy: [column], measures: unique },
      slots: { [trend.axis]: [column], [trend.values]: followed.map((m) => m.name) },
    },
  };
}

/**
 * The options the person changed on adding (`askOnAdd`, ADR 0264). Only those of what really ended
 * up in the data, and only those not left at their initial value. Those of a list (`list.*.key`) go
 * in the order of the fields of the first slot of the type.
 */
function askedOptions(
  type: EditorWidgetType,
  choice: WidgetChoice,
  data: { readonly compare?: unknown; readonly extra?: Readonly<Record<string, unknown>> } | null,
): Record<string, unknown> {
  const spec = type.data;
  if (spec === null || data === null) return {};
  const followed = spec.trend !== null && data.extra?.[spec.trend.extra] !== undefined;
  // Each option with how many fields of the first slot it reaches.
  const wanted = [
    ...(data.compare === undefined
      ? []
      : spec.asked.compare.map((option) => ({ option, upTo: Number.POSITIVE_INFINITY }))),
    ...(followed ? spec.asked.trend.map((option) => ({ option, upTo: spec.trend?.max ?? 0 })) : []),
  ];
  const picks = choice.fields[spec.slots[0]?.name ?? ""] ?? [];
  const single: Record<string, AskedValue> = {};
  const lists = new Map<string, Record<string, AskedValue>[]>();
  for (const { option, upTo } of wanted) {
    const [head = "", , key] = option.path.split(".");
    if (key === undefined) {
      const value = choice.asked?.[option.path];
      if (value !== undefined && value !== option.fallback) single[head] = value;
      continue;
    }
    picks.forEach((pick, index) => {
      const value = pick.options?.[option.path];
      if (pick.agg === null || index >= upTo) return;
      if (value === undefined || value === option.fallback) return;
      const items = lists.get(head) ?? picks.map((): Record<string, AskedValue> => ({}));
      const item = items[index];
      if (item) item[key] = value;
      lists.set(head, items);
    });
  }
  return { ...single, ...Object.fromEntries(lists) };
}

/**
 * The document with one more widget, at the end of the page (`placeBox`). It does not change the
 * one it receives.
 */
export function addWidget(
  document: DocumentObject,
  type: EditorWidgetType,
  choice: WidgetChoice,
  /** Every installed type: to know which widgets of the page take others. */
  types: readonly EditorWidgetType[] = [],
  /** What the person can use: with it, what is added gets connected to the page's filters. */
  catalog: Pick<FilterCatalog, "datasets" | "models"> = { datasets: [], models: [] },
): DocumentObject {
  const next: DocumentObject = structuredClone(document);
  const widgets = Array.isArray(next.widgets) ? next.widgets : [];
  const datasets = record(next.datasets);
  const models = record(next.models);
  const variables = record(next.variables);
  const id = unused(
    nameFrom(type.type, "widget"),
    new Set(widgets.map((w) => String(record(w).id))),
  );
  const title = choice.title.trim();
  const picked = Object.values(choice.fields).some((list) => list.length > 0);
  const data =
    type.data !== null && choice.dataset !== null && picked
      ? dataFor(
          type,
          choice,
          aliasOf(datasets, choice.dataset, "data"),
          parameterValues(
            variables,
            choice.dataset,
            choice.values ?? {},
            type.data.compare ? choice.compare?.rangeParam : undefined,
          ),
        )
      : null;
  const asked = choice.model;
  const modelData =
    type.data?.model === true &&
    asked !== undefined &&
    Object.values(asked.picks).some((list) => list.length > 0)
      ? modelDataFor(type, asked, aliasOf(models, asked.model, "model"))
      : null;
  const before = asked === undefined ? null : startingLookBack(type, asked.model);
  const isControl = type.category === "controls" && type.writes.length > 0;
  const sets =
    offersChoices(type) && (choice.sets?.sets ?? []).length > 0 ? choice.sets : undefined;
  const filtered = isControl && sets === undefined ? filteredColumn(choice) : null;
  const variable =
    sets !== undefined
      ? setsVariable(variables, id, title, sets)
      : isControl
        ? controlVariable(widgets, variables, type.writes, id, title, filtered?.column)
        : null;
  if (variable !== null) {
    const declared = record(variables[variable]);
    if (declared.type === "comparison" && declared.default === null) {
      variables[variable] = { ...declared, default: startingComparison(widgets) };
    }
  }
  const filtersBy =
    variable === null || filtered === null
      ? null
      : {
          dataset: aliasOf(datasets, filtered.dataset, "data"),
          column: filtered.column.name,
        };
  widgets.push({
    id,
    type: type.type,
    typeVersion: type.version,
    ...(title === "" ? {} : { title: title.slice(0, 200) }),
    layout: layoutFor(
      widgets,
      type,
      filterRowFor(widgets, type, types) ??
        (type.areas || type.areasFrom ? null : (choice.inside ?? null)),
      types,
    ),
    ...(data === null ? {} : { data }),
    ...(modelData === null
      ? {}
      : { modelData: { ...modelData, ...(before === null ? {} : { before }) } }),
    ...(filtersBy === null ? {} : { filtersBy }),
    options: {
      ...starterOptions(type.optionSchema, title === "" ? choice.typeName : title),
      ...askedOptions(type, choice, data),
    },
    ...(variable === null
      ? {}
      : { interactions: [{ on: "change", action: "set_variable", variable }] }),
  });
  next.datasets = datasets;
  const compared = data?.compare !== undefined;
  if (modelData !== null || filtersBy !== null || sets !== undefined || compared) {
    next.models = models;
    // Asking a model, saying what a control filters and stopping at the same point belong to today's version.
    toCurrentVersion(next);
  }
  next.variables = variables;
  next.widgets = clearingAll(widgets, types);
  return connectAdded(withAsked(document, next, [type]), id, {
    datasets: [choice.dataset, choice.filters?.dataset, ...catalog.datasets].flatMap(
      (d) => d ?? [],
    ),
    models: catalog.models,
  });
}

/**
 * What the gallery draws before adding (ADR 0373): the document with the widget `addWidget` would
 * put, alone and at the top. It keeps the sources, the variables and how it is connected to the
 * filters of the page, so it shows the figures it will show once added.
 */
export function previewDocument(...args: Parameters<typeof addWidget>): DocumentObject {
  const [, type] = args;
  const next = addWidget(...args);
  const added = record((next.widgets as unknown[]).at(-1));
  next.widgets = [{ ...added, layout: layoutFor([], type) }];
  return next;
}
