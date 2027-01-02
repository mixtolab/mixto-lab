/**
 * What the app stores about a model besides its document (F5a task 3, ADR 0239): the caps of its
 * texts and which parts of the document a measure depends on, to know whether its verified mark
 * still holds.
 */
import type { DataModel, DataModelMeasure } from "./data-model";
import { isFormulaMeasure } from "./data-model-formulas";
import { namesIn } from "./formula/names";

export const DATA_MODEL_NAME_MAX_LENGTH = 120;
export const DATA_MODEL_DESCRIPTION_MAX_LENGTH = 1000;
export const DATA_MODEL_NOTE_MAX_LENGTH = 500;

const own = <T>(map: Readonly<Record<string, T>>, name: string): T | undefined =>
  Object.hasOwn(map, name) ? map[name] : undefined;

/**
 * The measure and those its formula uses, and theirs too: if any of them changes, the figure can be
 * another. `throughSets`: also those its sets ask for, which say which rows go in and add nothing to the
 * figure. `null` if the model does not have that measure.
 */
function measuresBehind(
  model: DataModel,
  measure: string,
  { throughSets = false } = {},
): ReadonlyMap<string, DataModelMeasure> | null {
  const behind = new Map<string, DataModelMeasure>();
  const pending = [measure];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    const found = behind.has(name) ? undefined : own(model.measures, name);
    if (found === undefined) continue;
    behind.set(name, found);
    for (const set of (throughSets ? found.sets : undefined) ?? []) {
      const has = own(model.sets ?? {}, set)?.has;
      if (has !== undefined) pending.push(has);
    }
    if (isFormulaMeasure(found)) {
      pending.push(...namesIn(found.value.formula).measures.map((one) => one.name));
    }
  }
  return behind.has(measure) ? behind : null;
}

/**
 * Whether the measure's figure can be an amount that gets converted. The document is not enough to
 * know: one that says no currency takes that of the dataset column (ADR 0237, point 8), so
 * everything that does not count can depend on the rates, and a formula too.
 */
const mayConvert = (measure: DataModelMeasure): boolean =>
  isFormulaMeasure(measure) ||
  (measure.value.agg !== "count_rows" &&
    measure.value.agg !== "count" &&
    measure.value.agg !== "count_distinct");

/** The cuts of a formula's `TOTAL`s: model dimensions, which are named without a table. */
const cutsOf = (measure: DataModelMeasure): string[] =>
  isFormulaMeasure(measure)
    ? namesIn(measure.value.formula).columns.flatMap(({ table, name }) =>
        table === undefined ? [name] : [],
      )
    : [];

/** The sets a measure looks at by itself. */
const setsOf = (model: DataModel, measure: DataModelMeasure) =>
  (measure.sets ?? []).flatMap((name) => {
    const set = own(model.sets ?? {}, name);
    return set === undefined ? [] : [[name, set] as const];
  });

/** The tables that a measure itself names. */
function namedTables(model: DataModel, measure: DataModelMeasure): string[] {
  const sets = setsOf(model, measure).flatMap(
    ([, { dimension }]) => own(model.dimensions, dimension)?.table ?? [],
  );
  if (!isFormulaMeasure(measure)) return [measure.table, ...sets];
  const { formula, currency } = measure.value;
  const { columns, tables } = namesIn(formula);
  return [
    ...sets,
    ...tables.map((one) => one.name),
    ...columns.flatMap(({ table }) => (table === undefined ? [] : [table])),
    ...cutsOf(measure).flatMap((cut) => own(model.dimensions, cut)?.table ?? []),
    ...(currency?.kind === "column" ? currency.columns.map((one) => one.table) : []),
  ];
}

/**
 * The tables whose rows a measure computes over: the ones it or the measures it uses name. A filter
 * has to reach all of them. `null` if the model does not have that measure.
 */
export function dataModelMeasureRowTables(model: DataModel, measure: string): string[] | null {
  const behind = measuresBehind(model, measure);
  if (behind === null) return null;
  const tables = [...behind.values()].flatMap((one) => {
    if (!isFormulaMeasure(one)) return [one.table];
    const named = namesIn(one.value.formula);
    return [
      ...named.tables.map((each) => each.name),
      ...named.columns.flatMap(({ table }) => (table === undefined ? [] : [table])),
    ];
  });
  return [...new Set(tables)].sort();
}

/**
 * The columns a measure is made of: the ones it or the measures it uses name, each with its table
 * and only once. `null` if the model does not have that measure.
 */
export function dataModelMeasureColumns(
  model: DataModel,
  measure: string,
): { table: string; column: string }[] | null {
  const behind = measuresBehind(model, measure);
  if (behind === null) return null;
  const found = [...behind.values()].flatMap((one) => {
    if (isFormulaMeasure(one)) {
      return namesIn(one.value.formula).columns.flatMap(({ table, name }) =>
        table === undefined ? [] : [{ table, column: name }],
      );
    }
    const { value } = one;
    if (value.agg === "count_rows") return [];
    const table = "columnTable" in value ? value.columnTable : undefined;
    return [{ table: table ?? one.table, column: value.column }];
  });
  return [...new Map(found.map((one) => [JSON.stringify([one.table, one.column]), one])).values()];
}

/**
 * The tables that a measure's value can depend on: the ones it, its sets or the measures it uses name, those
 * reached from them through the relationships (all of them, not only those marked as default), the
 * calendar and, if it can be an amount, the rates. `null` if the model does not have that measure.
 */
export function dataModelMeasureTables(model: DataModel, measure: string): string[] | null {
  const behind = measuresBehind(model, measure, { throughSets: true });
  if (behind === null) return null;
  const parts = [...behind.values()];
  const reached = new Set(parts.flatMap((one) => namedTables(model, one)));
  const relations = Object.values(model.relations);
  let grew = true;
  while (grew) {
    grew = false;
    for (const { from, to, cardinality } of relations) {
      // A `one_to_one` is also traversed backwards.
      const back = cardinality === "one_to_one" && reached.has(to) ? from : null;
      const next = reached.has(from) && !reached.has(to) ? to : back;
      if (next !== null && !reached.has(next)) {
        reached.add(next);
        grew = true;
      }
    }
  }
  if (model.time?.calendar) reached.add(model.time.calendar.table);
  if (model.rates && parts.some(mayConvert)) reached.add(model.rates.table);
  return [...reached].sort();
}

/**
 * What in the workspace can change the figure without the model or its datasets changing: the time
 * zone and the first day of the week are received by the dataset queries, and the currency is that
 * of an amount that does not say its own. The language and the formats only change how it is sorted
 * and shown, and do not go in.
 */
export interface DataModelMeasureSettings {
  readonly timezone: string;
  readonly weekStart: number;
  /** Only if the figure can be an amount. */
  readonly currency?: string | undefined;
}

/**
 * The workspace settings with which a measure is computed, to store them with its mark. It errs on
 * the side of too much, like `dataModelMeasureBasis`: it does not look at whether the queries use
 * the zone or the week. `null` if the model does not have that measure.
 */
export function dataModelMeasureSettings(
  model: DataModel,
  measure: string,
  workspace: { readonly timezone: string; readonly weekStart: number; readonly currency: string },
): DataModelMeasureSettings | null {
  const definition = own(model.measures, measure);
  if (definition === undefined) return null;
  const { timezone, weekStart, currency } = workspace;
  return { timezone, weekStart, ...(mayConvert(definition) ? { currency } : {}) };
}

/**
 * The parts of the document that say what a measure is worth. Two models with the same basis
 * compute the same with the same data; if something in it changes, a verified mark stops holding.
 * It errs on the side of too much on purpose: everything the measure reaches goes in, whether it
 * uses it today or not.
 */
export function dataModelMeasureBasis(model: DataModel, measure: string) {
  const tables = dataModelMeasureTables(model, measure);
  const behind = measuresBehind(model, measure, { throughSets: true });
  if (tables === null || behind === null) return null;
  const inside = new Set(tables);
  const parts = [...behind.values()];
  return {
    measures: Object.fromEntries(behind),
    cuts: Object.fromEntries(
      [
        ...parts.flatMap(cutsOf),
        ...parts.flatMap((one) => setsOf(model, one).map(([, { dimension }]) => dimension)),
      ].map((name) => [name, own(model.dimensions, name) ?? null]),
    ),
    sets: Object.fromEntries(parts.flatMap((one) => setsOf(model, one))),
    tables: Object.fromEntries(tables.map((name) => [name, own(model.tables, name) ?? null])),
    relations: Object.fromEntries(
      Object.entries(model.relations).filter(([, relation]) => inside.has(relation.from)),
    ),
    time: model.time ?? null,
    rates: parts.some(mayConvert) ? (model.rates ?? null) : null,
    openTables: model.openTables
      .filter((one) => inside.has(one.table))
      .map((one) => JSON.stringify([one.table, one.attribute]))
      .sort(),
  };
}

/**
 * Which table is left open, on which dataset and for which attribute (ADR 0225, point 4.5). Both
 * go: pointing the same name at another dataset opens another thing, and opening another table of
 * the same dataset does too, because what limits it is its relationships.
 */
export function dataModelOpened(model: DataModel): string[] {
  const opened = model.openTables.map((one) =>
    JSON.stringify([one.table, own(model.tables, one.table)?.datasetId ?? null, one.attribute]),
  );
  return [...new Set(opened)].sort();
}
