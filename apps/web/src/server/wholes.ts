/**
 * The wholes the source is asked for (ADR 0403). A widget that shows the parts of something declares
 * which whole they are parts of. When adding up the parts gives it, nothing else is asked; when it may
 * not (an average, a ratio, a distinct count), the same calculation is asked again with fewer cuts,
 * over the same rows.
 *
 * Compared with another period, the parts that arrive are those of now: one that is no longer there
 * does not come, and what it was worth is in the whole of then. The whole is asked with its
 * comparison too, also when the parts add up to it (ADR 0404).
 */
import { type GroupEntry, groupField } from "@mixto/core";
import type { DataModel, DataModelMeasure } from "@mixto/core/data-model";
import type { ShapeContext, ShapeFieldRef, ShapeRequest } from "@mixto/query";
import type { NeededWhole, NeededWholes, WidgetColumn } from "@mixto/widgets";

/** What each widget may need, by its id. */
export type WidgetWholes = ReadonlyMap<string, NeededWholes>;

type Aggregation = NonNullable<WidgetColumn["agg"]>;
/** What goes in each slot, with the field each variable chose. */
export type Slots = Readonly<Record<string, readonly string[]>>;

/** What gives the same added up by parts as all at once: every row falls in a single part. */
const ADDS: ReadonlySet<Aggregation> = new Set(["sum", "count", "count_rows"]);
/** And what can be told from the parts without adding them up: the highest of all is one of theirs. */
const TOLD: ReadonlySet<Aggregation> = new Set([...ADDS, "min", "max"]);

/**
 * Whether the rows give a whole by themselves. The figure of a title is that of the rows that are
 * drawn, compared or not (ADR 0426); what some parts are of has to be all there is (ADR 0404).
 */
const given = (
  { said }: NeededWhole,
  puts: readonly (Aggregation | undefined)[],
  all: boolean,
): boolean => {
  const enough = said ? TOLD : ADDS;
  return (said || all) && puts.every((agg) => agg !== undefined && enough.has(agg));
};

/** The fields of the slots that still cut a whole. */
const cutsOf = (slots: Slots, { cuts }: NeededWhole): ReadonlySet<string> =>
  new Set(Object.entries(cuts).flatMap(([slot, fields]) => (slots[slot] ?? []).slice(0, fields)));

/** The slots without the cuts a whole does not have. */
function slotsWithout(slots: Slots, gone: ReadonlySet<string>): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(slots).flatMap(([slot, fields]) => {
      const left = fields.filter((field) => !gone.has(field));
      return left.length === 0 ? [] : [[slot, left]];
    }),
  );
}

/** The parts of each whole that keeps fewer cuts than what was asked: with the same ones it is it. */
function fewerCuts<Cut>(
  slots: Slots,
  wholes: NeededWholes,
  cuts: readonly Cut[],
  nameOf: (cut: Cut) => string,
) {
  return Object.entries(wholes).flatMap(([name, whole]) => {
    const wanted = cutsOf(slots, whole);
    const kept = cuts.filter((cut) => wanted.has(nameOf(cut)));
    if (kept.length === cuts.length) return [];
    const gone = new Set(cuts.map(nameOf).filter((cut) => !wanted.has(cut)));
    return [{ name, whole, kept, slots: slotsWithout(slots, gone) }];
  });
}

/** The field a place names, or the one its variable chose; `null` if it did not choose any it may. */
export function chosenField(ref: ShapeFieldRef, fields: ShapeContext["fields"]): string | null {
  if (typeof ref === "string") return ref;
  const choice = fields && Object.hasOwn(fields, ref.name) ? fields[ref.name] : undefined;
  return typeof choice?.value === "string" && choice.choices.includes(choice.value)
    ? choice.value
    : null;
}

/** The slots with the field each variable chose, or `null` if one did not choose any it may. */
function chosenSlots(slots: ShapeRequest["slots"], fields: ShapeContext["fields"]): Slots | null {
  const found = Object.entries(slots).map(
    ([slot, refs]) => [slot, refs.map((ref) => chosenField(ref, fields))] as const,
  );
  const all = found.flatMap(([slot, names]) => {
    const known = names.filter((name) => name !== null);
    return known.length === names.length ? [[slot, known] as const] : [];
  });
  return all.length === found.length ? Object.fromEntries(all) : null;
}

/**
 * The shapes that answer the wholes of a widget over a dataset. Without cuts in its shape its rows are
 * those of the dataset, and nothing says how they are put together.
 */
export function shapeWholes(
  request: ShapeRequest,
  wholes: NeededWholes,
  calculations: ReadonlyMap<string, Aggregation>,
  fields: ShapeContext["fields"],
  compared = false,
): ReadonlyMap<string, ShapeRequest> {
  const { shape } = request;
  const slots = chosenSlots(request.slots, fields);
  const cuts: readonly GroupEntry[] = shape?.groupBy ?? [];
  const names = new Set(cuts.map(groupField));
  const measured = Object.values(slots ?? {}).flatMap((fields) =>
    fields.filter((f) => !names.has(f)),
  );
  const puts = measured.map((field) => calculations.get(field));
  if (shape === undefined || slots === null || cuts.length === 0) return new Map();
  const { groupBy: _cuts, sort: _sort, limit: _limit, ...calculated } = shape;
  // Of what a cap of rows gathers, nobody knows which part each one was of: only the whole adds up.
  const gathers = shape.limit !== undefined;
  const needed = fewerCuts(slots, wholes, cuts, groupField).filter(
    ({ whole, kept }) => !given(whole, puts, !compared && !(gathers && kept.length > 0)),
  );
  return new Map(
    needed.map(({ name, kept, slots }) => [
      name,
      { shape: { ...calculated, ...(kept.length === 0 ? {} : { groupBy: kept }) }, slots },
    ]),
  );
}

/** What a question to a model says of its cuts; the rest travels as it is. */
export interface CutQuestion {
  readonly measures: readonly string[];
  readonly by: readonly { readonly dimension: string; readonly level?: string | undefined }[];
  readonly limit: { readonly rest: boolean } | null;
}

const measureOf = (model: DataModel, name: string): DataModelMeasure | undefined =>
  Object.hasOwn(model.measures, name) ? model.measures[name] : undefined;

/** How a measure of the model puts rows together, also one it declares itself. */
export function aggregationOf(model: DataModel, name: string): Aggregation | undefined {
  const measure = measureOf(model, name);
  return measure?.value.kind === "aggregate" ? measure.value.agg : undefined;
}

/** A photo of each date is not added up by dates, and two cuts may have different last dates. */
function putsOf(model: DataModel, name: string): Aggregation | undefined {
  const measure = measureOf(model, name);
  const byDate = measure !== undefined && "overTime" in measure && measure.overTime !== undefined;
  return byDate ? undefined : aggregationOf(model, name);
}

/** The questions that answer the wholes of a widget over a model. */
export function modelWholes<Question extends CutQuestion>(
  model: DataModel,
  question: Question,
  slots: Slots,
  wholes: NeededWholes,
): readonly { readonly name: string; readonly question: Question; readonly slots: Slots }[] {
  const { limit } = question;
  const puts = question.measures.map((name) => putsOf(model, name));
  /** All the rows are there, or the one that gathers the others. */
  const whole = limit === null || limit.rest;
  return fewerCuts(slots, wholes, question.by, ({ dimension }) => dimension)
    .filter(
      ({ whole: one, kept }) => !given(one, puts, whole && (limit === null || kept.length === 0)),
    )
    .map(({ name, kept, slots }) => ({
      name,
      question: { ...question, by: kept, sort: [], limit: null },
      slots,
    }));
}
