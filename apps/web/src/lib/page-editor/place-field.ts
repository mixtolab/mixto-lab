/**
 * What happens on touching a piece of data beside the page (ADR 0388): where it goes in the chart
 * that is chosen, which charts can start with it and what is left of one that becomes another. It
 * names no type and no subject: everything comes from what each type declares and from what the data
 * says of itself.
 */
import type { StartingQuestion } from "@mixto/widgets";
import { columnRole, isDate } from "./column-use";
import {
  lookBackOf,
  setComparison,
  setLookBack,
  settleSets,
  startCompared,
} from "./compare-widget";
import { isRecord } from "./document";
import {
  type BoundField,
  fieldsOf,
  heightOf,
  isGrouped,
  modelChoiceOf,
  moveSeries,
  pickIn,
  setField,
  setHeight,
  setModelField,
  widgetIn,
  writeQuestion,
} from "./edit-widget";
import {
  addWidget,
  type EditorColumn,
  type FieldPick,
  fitsSlot,
  nextPick,
  pickOf,
  totalsFor,
  trendFor,
  type WidgetChoice,
} from "./insert-widget";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorModelTable,
  EditorSlot,
  EditorWidgetType,
} from "./model";
import { fitsModelSlot, startsWith } from "./model-slots";
import {
  hasMeasure,
  type ModelChoice,
  modelDataFor,
  nextModelField,
  startingLookBack,
  withField,
  withNext,
} from "./model-widget";
import {
  type Brought,
  bringing,
  type Loose,
  type LooseUse,
  looseAt,
  looseRole,
  modelOf,
  ownField,
  startLevel,
  usesFor,
} from "./own-columns";
import { starterOptions } from "./starter";

type Dict = Record<string, unknown>;
const record = (value: unknown): Dict => (isRecord(value) ? value : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** What a model declares, or a column of its tables that it does not (ADR 0368). */
export type ModelDatum =
  | { readonly kind: "model"; readonly model: EditorModel; readonly field: EditorModelField }
  | ({ readonly kind: "loose"; readonly model: EditorModel } & Loose);

/** A piece of data that can be put in a chart: a column of a table, or what a model offers. */
export type Datum =
  | { readonly kind: "column"; readonly dataset: EditorDataset; readonly column: EditorColumn }
  | ModelDatum;

/** What a widget reads. */
export type DataSource =
  | { readonly kind: "dataset"; readonly dataset: EditorDataset }
  | { readonly kind: "model"; readonly model: EditorModel };

/** A place of a slot. `taken`: there is something there, which leaves. */
export interface FieldPlace {
  readonly slot: string;
  readonly index: number;
  readonly taken: boolean;
}

/** What it is for: to be measured or to separate by it. */
export function roleOf(datum: Datum): "measure" | "dimension" {
  if (datum.kind === "model") return datum.field.role;
  return datum.kind === "loose" ? looseRole(datum.model, datum) : columnRole(datum.column);
}

/** The column a piece of data of a model is, if it is only one: it can also be used another way. */
function looseOf(datum: ModelDatum): Loose | null {
  if (datum.kind === "loose") return datum;
  const { own, role, columns = [] } = datum.field;
  if (own?.kind === "rows") return looseAt(datum.model, own.table, null);
  if (own !== undefined) return looseAt(datum.model, own.table, own.column);
  const [only] = columns;
  if (role === "measure" || only === undefined || columns.length > 1) return null;
  return looseAt(datum.model, only.table, only.column);
}

/** The ways a piece of data of a model can be used in a slot, if it is not what it already is. */
export function usesIn(slot: EditorSlot, datum: ModelDatum): readonly LooseUse[] {
  const loose = looseOf(datum);
  return loose === null || loose.column?.hidden === true ? [] : usesFor(slot, datum.model, loose);
}

/**
 * What a piece of data of a model is in a slot: what the model says or, where that has no place, its
 * column used in the way the slot asks for. `null`: it has no place there.
 */
export function entering(slot: EditorSlot, datum: ModelDatum, use?: LooseUse): Brought | null {
  if (use === undefined && datum.kind === "model" && fitsModelSlot(slot, datum.field)) {
    return { model: datum.model, field: datum.field };
  }
  const uses = usesIn(slot, datum);
  const chosen = use === undefined ? uses[0] : use;
  const loose = looseOf(datum);
  if (loose === null || chosen === undefined || !uses.includes(chosen)) return null;
  return bringing(datum.model, loose, chosen);
}

/** The columns of a model, by their table, that a slot takes and the model does not declare. */
export function looseFor(
  slot: EditorSlot,
  model: EditorModel,
): readonly { readonly table: EditorModelTable; readonly columns: readonly EditorColumn[] }[] {
  const said = model.fields.filter(
    (one) => one.own === undefined && one.role === "dimension" && fitsModelSlot(slot, one),
  );
  return (model.tables ?? []).flatMap((table) => {
    const columns = (table.columns ?? []).filter(
      (column) =>
        column.hidden !== true &&
        usesFor(slot, model, { table, column }).length > 0 &&
        !said.some((one) =>
          one.columns?.some((at) => at.table === table.name && at.column === column.name),
        ),
    );
    return columns.length > 0 ? [{ table, columns }] : [];
  });
}

/** What a piece of data of a model is, before knowing where it goes. */
export function fieldOf(datum: ModelDatum): EditorModelField {
  if (datum.kind === "model") return datum.field;
  const measured = datum.column === null ? "count_rows" : "sum";
  return ownField(datum, roleOf(datum) === "measure" ? measured : null, "");
}

export const fitsIn = (slot: EditorSlot, datum: Datum): boolean =>
  datum.kind === "column" ? fitsSlot(slot, datum.column) : entering(slot, datum) !== null;

export const belongsTo = (datum: Datum, source: DataSource): boolean =>
  datum.kind === "column"
    ? source.kind === "dataset" && source.dataset.id === datum.dataset.id
    : source.kind === "model" && source.model.id === datum.model.id;

/** Whether a field of a model is that piece of data, however it is used. */
export function isUseOf(field: EditorModelField, datum: ModelDatum): boolean {
  if (datum.kind === "model" && field.name === datum.field.name) return true;
  const loose = field.own === undefined ? null : looseOf(datum);
  if (loose === null || field.own?.table !== loose.table.name) return false;
  return field.own.kind === "rows"
    ? loose.column === null
    : field.own.column === loose.column?.name;
}

/**
 * What a widget of the page reads; `null` if it reads nothing or the person does not see it. A model
 * comes with the columns the widget brings, as one more of what it offers.
 */
export function sourceOf(
  document: DocumentObject | null,
  widget: Dict | null,
  { datasets, models }: { datasets: readonly EditorDataset[]; models: readonly EditorModel[] },
): DataSource | null {
  const found = <Source extends { readonly id: string }>(
    declared: unknown,
    alias: unknown,
    sources: readonly Source[],
  ) => {
    const id = String(record(record(declared)[String(alias)]).id).toLowerCase();
    return sources.find((source) => source.id.toLowerCase() === id);
  };
  if (isRecord(widget?.modelData)) {
    const model = found(document?.models, widget.modelData.model, models);
    return model === undefined ? null : { kind: "model", model: modelOf(model, widget) };
  }
  if (!isRecord(widget?.data)) return null;
  const dataset = found(document?.datasets, widget.data.dataset, datasets);
  return dataset === undefined ? null : { kind: "dataset", dataset };
}

const slotsOf = (type: EditorWidgetType): readonly EditorSlot[] => type.data?.slots ?? [];
/** A slot for both things shows what separates first, and then what is measured. */
const both = (slot: EditorSlot) => slot.roles.length > 1 && slot.max > 1;
const slotNamed = (type: EditorWidgetType, name: string) =>
  slotsOf(type).find((slot) => slot.name === name);

/**
 * How many more fit in a slot. One that goes field by field with another has as many places as that
 * one shows.
 */
export function roomIn(type: EditorWidgetType, widget: Dict | null, slot: EditorSlot): number {
  const count = (name: string) => fieldsOf(widget, name).length;
  const leader = slotsOf(type).find((one) => one.alongside?.slots.includes(slot.name));
  const most = leader === undefined ? slot.max : Math.min(slot.max, count(leader.name));
  return Math.max(0, most - count(slot.name));
}

/** What is configured one by one of a slot, if its fields go one beside another and can be moved. */
const seriesOf = (type: EditorWidgetType, slot: string) =>
  type.panel?.series.find((one) => one.slot === slot);

/** What a field of a slot for both things is in it: what separates, or what is measured. */
function isMeasured(field: BoundField, widget: Dict | null, datum: Datum): boolean {
  if (field.kind === "fixed") return true;
  if (field.kind === "model") {
    if (datum.kind === "column") return false;
    const { fields } = modelOf(datum.model, widget);
    return fields.find((one) => one.name === field.name)?.role === "measure";
  }
  if (isGrouped(widget)) return field.agg !== null;
  const columns = datum.kind === "column" ? datum.dataset.columns : [];
  const column = columns.find((one) => one.name === field.column);
  return column !== undefined && columnRole(column) === "measure";
}

/**
 * The place where one more goes. What separates the rows is read before what is measured of them: in a
 * slot for both things it enters before the first figure, and its place can be changed afterwards.
 * One that takes the place of another, or that goes among others of its kind, goes where it was said.
 */
export function placeIn<Place extends Pick<FieldPlace, "slot" | "index">>(
  type: EditorWidgetType,
  widget: Dict | null,
  datum: Datum,
  place: Place,
  use?: LooseUse,
): Place {
  const slot = slotNamed(type, place.slot);
  const fields = fieldsOf(widget, place.slot);
  const series = seriesOf(type, place.slot);
  if (slot === undefined || !both(slot) || place.index < fields.length) return place;
  const entered = datum.kind === "column" ? roleOf(datum) : entering(slot, datum, use)?.field.role;
  if (entered !== "dimension" || series === undefined || series.paired.length > 0) return place;
  const first = fields.findIndex((field) => isMeasured(field, widget, datum));
  return first < 0 ? place : { ...place, index: first };
}

/** The places where the widget already shows that piece of data. */
export function placesOf(
  type: EditorWidgetType,
  widget: Dict | null,
  datum: Datum,
): readonly FieldPlace[] {
  const known =
    datum.kind === "column"
      ? new Set<string>()
      : new Set(
          modelOf(datum.model, widget)
            .fields.filter((one) => isUseOf(one, datum))
            .map((one) => one.name),
        );
  return slotsOf(type).flatMap(({ name }) =>
    fieldsOf(widget, name).flatMap((field, index) => {
      const same =
        datum.kind === "column"
          ? field.kind === "column" && field.column === datum.column.name
          : field.kind === "model" && known.has(field.name);
      return same ? [{ slot: name, index, taken: true }] : [];
    }),
  );
}

/**
 * Where it goes on touching it, without having said a place. What separates goes to the first slot
 * with room, also one that may be empty; what is measured, only to one the chart cannot be without:
 * a goal or a projection is something else, and is chosen on purpose. Without room, it takes the
 * place of the last one of the first slot. `null`: the chart has nowhere to draw it.
 */
export function placeFor(
  type: EditorWidgetType,
  widget: Dict | null,
  datum: Datum,
): FieldPlace | null {
  const role = roleOf(datum);
  const natural = slotsOf(type).filter(
    (slot) =>
      slot.roles.includes(role) &&
      fitsIn(slot, datum) &&
      (role === "dimension" || slot.min > 0) &&
      slot.goalOf === undefined,
  );
  const count = (slot: EditorSlot) => fieldsOf(widget, slot.name).length;
  const free = natural.find((slot) => count(slot) < slot.max);
  if (free) {
    const last = { slot: free.name, index: count(free), taken: false };
    return placeIn(type, widget, datum, last);
  }
  const [first] = natural;
  return first ? { slot: first.name, index: first.max - 1, taken: true } : null;
}

/**
 * The document with that piece of data in that place; `null` if it cannot be written here. In a place
 * that is not taken and has others after it, it goes between them.
 */
export function putField(
  document: DocumentObject,
  id: string,
  type: EditorWidgetType,
  datum: Datum,
  place: Pick<FieldPlace, "slot" | "index"> & { readonly taken?: boolean },
  /** How a column of a model is used there; without it, as proposed. */
  use?: LooseUse,
): DocumentObject | null {
  const widget = widgetIn(document, id);
  const slot = slotNamed(type, place.slot);
  if (slot === undefined || !fitsIn(slot, datum)) return null;
  const last = fieldsOf(widget, place.slot).length;
  const series = seriesOf(type, place.slot);
  if (place.taken === false && place.index < last && series !== undefined) {
    const added = putField(document, id, type, datum, { slot: place.slot, index: last }, use);
    return added && moveSeries(added, id, series, last, place.index);
  }
  if (datum.kind !== "column") {
    const seen = { ...datum, model: modelOf(datum.model, widget) };
    const brought = entering(slot, seen, use);
    const choice = brought === null ? null : modelChoiceOf(document, widget, brought.model);
    if (brought === null || choice === null) return null;
    const { name } = brought.field;
    const level = choice.levels[name] ?? startLevel(slot, brought.field) ?? undefined;
    return setModelField(document, id, type, choice, slot.name, place.index, name, level);
  }
  const pick: FieldPick = isGrouped(widget)
    ? pickOf(slot, datum.column)
    : { column: datum.column.name, agg: null };
  return setField(document, id, type, slot.name, place.index, pick);
}

/** Why a field cannot be taken out: the chart needs it, or another one would take its place. */
export type RemovalBlock = "needed" | "paired" | "last_measure";

export function removalBlock(
  type: EditorWidgetType,
  widget: Dict | null,
  source: DataSource | null,
  place: Pick<FieldPlace, "slot" | "index">,
): RemovalBlock | null {
  const slot = slotNamed(type, place.slot);
  const fields = fieldsOf(widget, place.slot);
  if (slot === undefined || fields.length <= slot.min) return "needed";
  // It goes by place with those of another slot: without it, those after it would go with others.
  const paired = slotsOf(type).some((one) => one.alongside?.slots.includes(place.slot));
  if (paired && place.index < fields.length - 1) return "paired";
  if (source?.kind === "model") {
    const measures = new Set(
      source.model.fields.filter((one) => one.role === "measure").map((one) => one.name),
    );
    const others = slotsOf(type).flatMap(({ name }) =>
      fieldsOf(widget, name).filter((_, i) => name !== place.slot || i !== place.index),
    );
    const measured = (field: BoundField) =>
      field.kind === "model" ? measures.has(field.name) : field.kind === "fixed";
    if (!others.some(measured)) {
      return "last_measure";
    }
  }
  return null;
}

// ── A chart that starts with a piece of data ───────────────────────────────────────────

const EMPTY_CHOICE = { fields: {}, title: "" } as const;

/** What a new chart of that type would show; `null` if the data does not say how to complete it. */
function choiceWith(type: EditorWidgetType, datum: Datum, typeName: string): WidgetChoice | null {
  if (datum.kind !== "column" && type.data?.model !== true) return null;
  const place = placeFor(type, null, datum);
  if (place === null) return null;
  const base = { ...EMPTY_CHOICE, typeName };
  if (datum.kind !== "column") {
    const first = slotNamed(type, place.slot);
    const seeded = first === undefined ? null : entering(first, datum);
    if (first === undefined || seeded === null) return null;
    const { model } = datum;
    let choice = withField(first, { model, picks: {}, levels: {}, currency: "" }, seeded);
    for (const slot of slotsOf(type)) {
      const own = choice.picks[slot.name] ?? [];
      if (both(slot) && slot.min > 0) {
        const other = seeded.field.role === "measure" ? "dimension" : "measure";
        const beside = nextModelField({ ...slot, roles: [other] }, choice);
        if (beside === null) continue;
        const names = inOrder(own, beside.field.name, other);
        choice = { ...choice, model: beside.model, picks: { ...choice.picks, [slot.name]: names } };
      } else if (own.length < startsWith(slot)) {
        const next = withNext(slot, choice);
        if (next === null && slot.min > 0) return null;
        choice = next ?? choice;
      }
    }
    return hasMeasure(choice) ? { ...base, dataset: null, model: choice } : null;
  }
  const { dataset } = datum;
  const seed = slotNamed(type, place.slot);
  if (seed === undefined) return null;
  const fields: Record<string, FieldPick[]> = { [seed.name]: [pickOf(seed, datum.column)] };
  for (const slot of slotsOf(type)) {
    const own = fields[slot.name] ?? [];
    const used = Object.values(fields).flat();
    if (both(slot) && slot.min > 0) {
      const other = roleOf(datum) === "measure" ? "dimension" : "measure";
      const beside = nextPick({ ...slot, roles: [other] }, dataset, used);
      if (beside) fields[slot.name] = inOrder(own, beside, other);
    } else if (own.length < startsWith(slot)) {
      const next = nextPick(slot, dataset, used);
      if (next !== null) fields[slot.name] = [...own, next];
      else if (slot.min > 0) return null;
    }
  }
  return { ...base, dataset, fields };
}

const inOrder = <T>(own: readonly T[], beside: T, role: "measure" | "dimension"): T[] =>
  role === "dimension" ? [beside, ...own] : [...own, beside];

/** What one asks first of a date, of a name and of a figure. */
const ASKED_OF: Readonly<Record<"date" | "name" | "measure", readonly StartingQuestion[]>> = {
  date: ["over_time", "crossed", "detail"],
  name: ["by_name", "share", "crossed", "detail"],
  measure: ["over_time", "by_name", "figure", "share", "crossed", "detail"],
};

function kindOf(datum: Datum): keyof typeof ASKED_OF {
  if (roleOf(datum) === "measure") return "measure";
  const dated =
    datum.kind === "model"
      ? datum.field.levels.length > 0
      : datum.column !== null && isDate(datum.column);
  return dated ? "date" : "name";
}

/**
 * The types that can start with that piece of data: first those that answer what one asks of it
 * (`starts`), then the others in the order they are installed.
 */
export function typesFor(
  types: readonly EditorWidgetType[],
  datum: Datum,
): readonly EditorWidgetType[] {
  const asked = ASKED_OF[kindOf(datum)];
  const turn = ({ starts }: EditorWidgetType) => {
    const at = starts === undefined ? -1 : asked.indexOf(starts.question);
    return at < 0 ? asked.length : at;
  };
  return types
    .filter((type) => isOffered(type) && choiceWith(type, datum, "") !== null)
    .sort((a, b) => turn(a) - turn(b));
}

/**
 * It is drawn from data and is configured on screen: a text or one written by hand is not. Nor is one
 * that cannot be without a goal: which figure is the goal of another is not something to guess.
 */
const isOffered = (type: EditorWidgetType): boolean =>
  type.data !== null &&
  type.category !== "free" &&
  (type.data.required || type.writes.length > 0) &&
  !type.data.slots.some((slot) => slot.min > 0 && slot.goalOf !== undefined);

/** The document with a new chart that shows that piece of data, and which one it is. */
export function startWith(
  document: DocumentObject,
  type: EditorWidgetType,
  datum: Datum,
  typeName: string,
  types: readonly EditorWidgetType[],
  catalog: Parameters<typeof addWidget>[4],
  /** What the dataset cannot be read without (`pendingParameters`). */
  values: Readonly<Record<string, unknown>> = {},
  inside: WidgetChoice["inside"] = null,
): { readonly document: DocumentObject; readonly id: string } | null {
  const choice = choiceWith(type, datum, typeName);
  if (choice === null) return null;
  const before = new Set(list(document.widgets).map((one) => record(one).id));
  const next = addWidget(document, type, { ...choice, values, inside }, types, catalog);
  const id = list(next.widgets)
    .map((one) => record(one).id)
    .find((one) => !before.has(one));
  if (typeof id !== "string") return null;
  const source = datum.kind === "column" ? { dataset: datum.dataset } : { model: datum.model };
  const compared = startCompared(next, id, type, source);
  return {
    document: datum.kind === "column" ? compared : settleSets(compared, id, datum.model),
    id,
  };
}

// ── One that becomes another ───────────────────────────────────────────────────────────

/** A field of the widget as it is looked for a place in another type. */
interface Moving {
  /** As the slot has it: a name of the result, or a reference written by hand. */
  readonly value: unknown;
  readonly role: "measure" | "dimension";
  /** A goal or something that goes with another: it only goes to a slot for the same thing. */
  readonly aside: { readonly slot: string; readonly goal: boolean } | null;
  readonly fits: (slot: EditorSlot) => boolean;
}

/** What the widget shows, in the order it shows it. `null` if it asks for something not offered. */
function movingOf(
  document: DocumentObject,
  type: EditorWidgetType,
  widget: Dict,
  source: DataSource,
): readonly Moving[] | null {
  if (source.kind === "model" && modelChoiceOf(document, widget, source.model) === null)
    return null;
  const bound = source.kind === "model" ? record(widget.modelData) : record(widget.data);
  const raw = source.kind === "dataset" && !isGrouped(widget);
  return slotsOf(type).flatMap((slot) => {
    const fields = fieldsOf(widget, slot.name);
    const apart = slot.roles.every((role) => role === "measure") && slot.min === 0;
    const aside = apart ? { slot: slot.name, goal: slot.goalOf !== undefined } : null;
    return list(record(bound.slots)[slot.name]).flatMap((value, i): Moving[] => {
      const field = fields[i];
      if (field === undefined) return [];
      if (field.kind === "fixed") {
        const role = slot.roles.includes("measure") ? "measure" : "dimension";
        return [{ value, role, aside, fits: (one) => one.roles.includes(role) }];
      }
      if (field.kind === "model") {
        if (source.kind !== "model") return [];
        const found = source.model.fields.find((one) => one.name === field.name);
        if (found === undefined) return [];
        return [{ value, role: found.role, aside, fits: (one) => fitsModelSlot(one, found) }];
      }
      if (source.kind !== "dataset") return [];
      const column = source.dataset.columns.find((one) => one.name === field.column);
      if (column === undefined) return [];
      const role = raw
        ? roleOf({ kind: "column", dataset: source.dataset, column })
        : field.agg === null
          ? "dimension"
          : "measure";
      const fits = (one: EditorSlot) =>
        one.roles.includes(role) && (field.agg !== null || fitsSlot(one, column));
      return [{ value, role, aside, fits }];
    });
  });
}

/** Each slot of the new type with what goes to it: first what it cannot be without, then the rest. */
function sharedOut(
  type: EditorWidgetType,
  moving: readonly Moving[],
): Readonly<Record<string, readonly unknown[]>> {
  const out: Record<string, unknown[]> = {};
  const left = moving.filter((one) => one.aside === null);
  const take = (slot: EditorSlot, upTo: number) => {
    const taken = out[slot.name] ?? [];
    out[slot.name] = taken;
    for (let i = 0; i < left.length && taken.length < upTo; ) {
      const one = left[i];
      if (one?.fits(slot)) {
        taken.push(one.value);
        left.splice(i, 1);
      } else i += 1;
    }
  };
  const main = slotsOf(type).filter((slot) => slot.min > 0);
  for (const slot of main) take(slot, slot.min);
  for (const slot of main) take(slot, slot.max);
  for (const slot of slotsOf(type)) {
    if (slot.min > 0) continue;
    if (slot.roles.includes("dimension")) take(slot, slot.max);
    const goal = slot.goalOf !== undefined;
    const same = moving.filter(
      (one) => one.aside !== null && (goal ? one.aside.goal : one.aside.slot === slot.name),
    );
    const values = same.filter((one) => one.fits(slot)).map((one) => one.value);
    out[slot.name] = [...(out[slot.name] ?? []), ...values].slice(0, slot.max);
  }
  return Object.fromEntries(Object.entries(out).filter(([, values]) => values.length > 0));
}

/**
 * The same widget drawn as another type: with its place, its title and its data, and the settings
 * both types understand the same way. What the new one asks for and is not there is proposed from
 * the same source; `null` if that does not say it.
 */
export function changeType(
  document: DocumentObject,
  id: string,
  from: EditorWidgetType,
  to: EditorWidgetType,
  source: DataSource,
  typeName: string,
): DocumentObject | null {
  const next: DocumentObject = structuredClone(document);
  const widget = widgetIn(next, id);
  if (widget === null || to.data === null || (source.kind === "model" && !to.data.model)) {
    return null;
  }
  const moving = movingOf(next, from, widget, source);
  if (moving === null) return null;
  const slots = sharedOut(to, moving);
  widget.type = to.type;
  widget.typeVersion = to.version;
  widget.options = keptOptions(widget, from, to, typeName);
  const interactions = list(widget.interactions).filter((one) => isHeard(one, to));
  if (interactions.length > 0) widget.interactions = interactions;
  else delete widget.interactions;
  const done =
    source.kind === "model"
      ? askingModel(next, id, to, source.model, slots)
      : askingDataset(next, id, to, source.dataset, slots, from);
  if (done === null) return null;
  const height = heightOf(widgetIn(done, id) ?? {});
  const { h } = to.minSizes.desktop;
  return height !== null && height < h ? setHeight(done, id, h) : done;
}

/** Whether the new type says that event, with its point if the action uses it. */
function isHeard(interaction: unknown, type: EditorWidgetType): boolean {
  const { on, from, pass } = record(interaction);
  const event = type.events?.[String(on)];
  if (event === undefined) return false;
  const byPoint =
    from !== undefined || Object.values(record(pass)).some((one) => record(one).kind === "point");
  return event.point || !byPoint;
}

/** The settings that mean the same in both, and what the new type cannot be without. */
function keptOptions(
  widget: Dict,
  from: EditorWidgetType,
  to: EditorWidgetType,
  typeName: string,
): Dict {
  const schemaOf = (type: EditorWidgetType, option: string) =>
    JSON.stringify(record(record(type.optionSchema).properties)[option]);
  const kept = Object.entries(record(widget.options)).filter(([option]) => {
    const own = schemaOf(from, option);
    return own !== undefined && own === schemaOf(to, option);
  });
  const text = typeof widget.title === "string" ? widget.title : typeName;
  return { ...starterOptions(to.optionSchema, text), ...Object.fromEntries(kept) };
}

function askingModel(
  document: DocumentObject,
  id: string,
  type: EditorWidgetType,
  model: EditorModel,
  slots: Readonly<Record<string, readonly unknown[]>>,
): DocumentObject | null {
  const widget = widgetIn(document, id);
  const choice = modelChoiceOf(document, widget, model);
  if (widget === null || choice === null) return null;
  const picks = Object.fromEntries(
    Object.entries(slots).map(([slot, fields]) => [slot, fields.map(pickIn)]),
  );
  let chosen: ModelChoice = { ...choice, picks };
  for (const slot of slotsOf(type)) {
    for (;;) {
      const count = chosen.picks[slot.name]?.length ?? 0;
      if (count >= startsWith(slot)) break;
      const next = withNext(slot, chosen);
      if (next === null && count < slot.min) return null;
      if (next === null) break;
      chosen = next;
    }
  }
  if (!hasMeasure(chosen)) return null;
  const { model: alias, sort } = record(widget.modelData);
  const asked = modelDataFor(type, chosen, String(alias));
  const names = new Set([
    ...asked.measures,
    ...(asked.by ?? []).map((one) => one.dimension),
    ...Object.values(asked.slots).flat().map(pickIn),
  ]);
  writeQuestion(
    document,
    widget,
    asked,
    list(sort).filter((one) => names.has(pickIn(record(one).field))),
  );
  // A type that does not draw the other period does not ask for it, nor for those before.
  const drawn = type.data?.compare === true ? document : setComparison(document, id, null, null);
  const before = startingLookBack(type, model);
  const looks = lookBackOf(widget) !== null;
  const next = looks === (before !== null) ? drawn : setLookBack(drawn, id, before);
  return settleSets(next, id, model);
}

function askingDataset(
  document: DocumentObject,
  id: string,
  type: EditorWidgetType,
  dataset: EditorDataset,
  slots: Readonly<Record<string, readonly unknown[]>>,
  from: EditorWidgetType,
): DocumentObject | null {
  const widget = widgetIn(document, id);
  if (widget === null) return null;
  const data = record(widget.data);
  const shape = record(data.shape);
  // Rows shown one by one are joined to be drawn: only a table shows them as they come.
  const joins = !isGrouped(widget) && !slotsOf(type).some(both);
  if (joins && shape.calculated !== undefined) return null;
  const followed = trendColumnOf(from, data);
  delete data.extra;
  if (joins) data.shape = { ...shape, groupBy: [] };
  data.slots = joins ? {} : structuredClone(slots);
  let next = document;
  if (joins) {
    for (const slot of slotsOf(type)) {
      (slots[slot.name] ?? []).forEach((name, index) => {
        const column = dataset.columns.find((one) => one.name === name);
        if (column) next = setField(next, id, type, slot.name, index, pickOf(slot, column));
      });
    }
  }
  for (const slot of slotsOf(type)) {
    for (;;) {
      const fields = fieldsOf(widgetIn(next, id), slot.name);
      if (fields.length >= startsWith(slot)) break;
      const used = slotsOf(type).flatMap(({ name }) =>
        fieldsOf(widgetIn(next, id), name).flatMap((field) =>
          field.kind === "column" ? [{ column: field.column, agg: field.agg }] : [],
        ),
      );
      const pick = nextPick(slot, dataset, used);
      if (pick === null && fields.length < slot.min) return null;
      if (pick === null) break;
      next = setField(next, id, type, slot.name, fields.length, pick);
    }
  }
  const written = widgetIn(next, id);
  if (written) onlyShown(type, written, dataset, followed);
  return next;
}

/** The date column the sparkline of the widget goes by, if it draws one. */
function trendColumnOf(type: EditorWidgetType, data: Dict): string | undefined {
  const { trend = null } = type.data ?? {};
  if (trend === null) return undefined;
  const [column] = list(record(record(record(data.extra)[trend.extra]).slots)[trend.axis]);
  return typeof column === "string" ? column : undefined;
}

/** Leaves the shape asking only for what is shown, with the additional shapes the new type draws. */
function onlyShown(
  type: EditorWidgetType,
  widget: Dict,
  dataset: EditorDataset,
  trend: string | undefined,
): void {
  const data = record(widget.data);
  const shape = record(data.shape);
  const slots = record(data.slots);
  const shown = new Set(Object.values(slots).flatMap(list));
  // What is calculated from others needs them, also when they are not seen.
  const uses = JSON.stringify([shape.calculated ?? [], record(data.compare).against ?? null]);
  const keep = (name: unknown) => shown.has(name) || uses.includes(JSON.stringify(name));
  const left = {
    groupBy: list(shape.groupBy).filter(keep),
    measures: list(shape.measures).filter((one) => keep(record(one).name)),
    sort: list(shape.sort).filter((one) => keep(record(one).field)),
  };
  for (const [key, values] of Object.entries(left)) {
    if (values.length > 0) shape[key] = values;
    else delete shape[key];
  }
  if (Object.keys(shape).length > 0) data.shape = shape;
  else delete data.shape;
  if (type.data?.compare !== true || left.measures.length === 0) delete data.compare;
  const named = Object.fromEntries(
    Object.entries(slots).map(([slot, names]) => [slot, list(names).map(String)]),
  );
  const measures = left.measures.map(record) as unknown as Parameters<typeof totalsFor>[2];
  const plain = { ...EMPTY_CHOICE, typeName: "", dataset };
  const extra = {
    ...trendFor(type, trend === undefined ? plain : { ...plain, trend }, named, measures),
    ...(left.groupBy.length > 0 ? totalsFor(type, named, measures) : {}),
  };
  if (Object.keys(extra).length > 0) data.extra = extra;
}
