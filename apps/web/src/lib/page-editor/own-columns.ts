/**
 * The columns of a model that the model does not declare, used in a chart (ADR 0368). Each one becomes
 * one more measure or cut of the model as that chart sees it, so whoever fills a slot, names a field or
 * looks at what goes together treats it like the others.
 */
import { GRANULARITIES, type OwnColumn } from "@mixto/core";
import {
  type Aggregation,
  aggregationsFor,
  columnRole,
  type EditorColumn,
  isDate,
  isDeclaredMeasure,
  isNumeric,
  usualCalculation,
} from "./column-use";
import { isRecord, nameFrom } from "./document";
import type {
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorModelLevel,
  EditorModelTable,
  EditorSlot,
} from "./model";
import { fitsModelSlot, levelsFor } from "./model-slots";

/** The usual levels the engine knows how to cut: by hour, not yet. */
export const PERIOD_LEVELS: readonly EditorModelLevel[] = GRANULARITIES.filter(
  (level) => level !== "hour",
).map((name) => ({ name, label: null, type: "date" }));

/** A column of a table of the model, or its rows (`null`): what is counted has no column. */
export interface Loose {
  readonly table: EditorModelTable;
  readonly column: EditorColumn | null;
}

/** How it is used: to separate by it (`null`), or calculated. */
export type LooseUse = Aggregation | "count_rows" | null;

/** How a column a chart brings is used there. */
export const usedAs = (own: OwnColumn): LooseUse =>
  own.kind === "dimension" ? null : own.kind === "rows" ? "count_rows" : own.agg;

/** The models with the columns of each table, which are those of its dataset. */
export function withTableColumns(
  models: readonly EditorModel[],
  datasets: readonly EditorDataset[],
): readonly EditorModel[] {
  const byId = new Map(datasets.map((one) => [one.id.toLowerCase(), one]));
  return models.map((model) => ({
    ...model,
    tables: (model.tables ?? []).map((table) => {
      const dataset = byId.get(table.datasetId);
      return dataset === undefined
        ? table
        : { ...table, label: table.label ?? dataset.name, columns: dataset.columns };
    }),
  }));
}

const labelOf = ({ table, column }: Loose) =>
  column === null ? (table.label ?? table.name) : (column.label ?? column.name);

/** How a chart asks for it. A snapshot is not added up over time: its last picture is taken. */
export function ownDefinition({ table, column }: Loose, use: LooseUse): OwnColumn {
  const held = table.snapshot === true ? ({ overTime: "last" } as const) : {};
  if (column === null || use === "count_rows") {
    // Its name is that of the table, which the model may not have written.
    const label = labelOf({ table, column: null }).slice(0, 120);
    return { kind: "rows", label, table: table.name, ...held };
  }
  const at = { table: table.name, column: column.name };
  if (use === null) return { kind: "dimension", ...at, ...(isDate(column) ? { date: true } : {}) };
  return { kind: "measure", ...at, agg: use, ...held };
}

/** That column as a measure or a cut of the model, with that name. */
export function ownField(loose: Loose, use: LooseUse, name: string): EditorModelField {
  const { table, column } = loose;
  const own = ownDefinition(loose, use);
  const base = {
    name,
    label: ("label" in own ? own.label : undefined) ?? labelOf(loose),
    description: null,
    levelRequired: false,
    money: false,
    own,
    columns: column === null ? [] : [{ table: table.name, column: column.name }],
    ...(column?.hidden === true ? { hidden: true } : {}),
  };
  if (own.kind === "dimension") {
    const date = column !== null && isDate(column);
    return {
      ...base,
      role: "dimension",
      type: column?.type ?? "text",
      levels: date ? PERIOD_LEVELS : [],
    };
  }
  const agg = own.kind === "rows" ? "count_rows" : own.agg;
  return {
    ...base,
    role: "measure",
    type: "decimal",
    levels: [],
    unit: agg.startsWith("count") ? null : (column?.unit ?? null),
    calculation: { kind: "aggregate", agg, table: table.name, column: column?.name ?? null },
    tables: [table.name],
  };
}

const sameUse = (a: OwnColumn, b: OwnColumn) =>
  a.table === b.table &&
  usedAs(a) === usedAs(b) &&
  ("column" in a ? a.column : null) === ("column" in b ? b.column : null);

/** A field, and the model that has it: with one more if it was not among what it declares. */
export interface Brought {
  readonly model: EditorModel;
  readonly field: EditorModelField;
}

/** The model with that column among what it offers, and the field it is there. */
export function bringing(model: EditorModel, loose: Loose, use: LooseUse): Brought {
  const definition = ownDefinition(loose, use);
  const known = model.fields.find((one) => one.own !== undefined && sameUse(one.own, definition));
  if (known !== undefined) return { model, field: known };
  const taken = new Set(model.fields.map((one) => one.name));
  const column = loose.column?.name ?? loose.table.name;
  const text = use === null || use === "count_rows" ? column : `${use}_${column}`;
  const base = `_${nameFrom(text, use ?? "column")}`;
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = `${base.slice(0, 36)}_${n}`;
  const field = ownField(loose, use, name);
  return { model: { ...model, fields: [...model.fields, field] }, field };
}

/** The model as a chart sees it: with the columns the chart brings. */
export function modelOf(model: EditorModel, widget: unknown): EditorModel {
  const modelData = isRecord(widget) ? widget.modelData : undefined;
  const columns = isRecord(modelData) ? modelData.columns : undefined;
  if (!isRecord(columns)) return model;
  const brought = Object.entries(columns).flatMap(([name, own]): EditorModelField[] => {
    const loose = isRecord(own) ? looseAt(model, String(own.table), own.column) : null;
    if (loose === null || !isRecord(own)) return [];
    // What the page has may still be being written by hand: whoever saves it checks it.
    const written = own as unknown as OwnColumn;
    const field = ownField(loose, usedAs(written), name);
    return [{ ...field, label: written.label ?? field.label, own: written }];
  });
  const names = new Set(brought.map((one) => one.name));
  return { ...model, fields: [...model.fields.filter((one) => !names.has(one.name)), ...brought] };
}

/** The column of that table by its name; without one, its rows. `null` if it is not there anymore. */
export function looseAt(model: EditorModel, table: string, column: unknown): Loose | null {
  const found = model.tables?.find((one) => one.name === table);
  if (found === undefined) return null;
  if (typeof column !== "string") return { table: found, column: null };
  const own = found.columns?.find((one) => one.name === column);
  return own === undefined ? null : { table: found, column: own };
}

/** The `columns` part of a question: those of its names that are not of the model. */
export function columnsOf(names: readonly string[], model: EditorModel) {
  const own = model.fields.flatMap((one) =>
    one.own !== undefined && names.includes(one.name) ? [[one.name, one.own] as const] : [],
  );
  return own.length > 0 ? { columns: Object.fromEntries(own) } : {};
}

/** Leaves the columns that something of the question still names, also a filter of the page. */
export function pruneColumns(modelData: Record<string, unknown>): void {
  if (!isRecord(modelData.columns)) return;
  const named = (key: string, field: string) =>
    (Array.isArray(modelData[key]) ? modelData[key] : []).map((one: unknown) =>
      isRecord(one) ? one[field] : one,
    );
  const asked = new Set([
    ...named("measures", ""),
    ...named("by", "dimension"),
    ...named("filters", "field"),
  ]);
  const kept = Object.entries(modelData.columns).filter(([name]) => asked.has(name));
  if (kept.length > 0) modelData.columns = Object.fromEntries(kept);
  else delete modelData.columns;
}

// ── What goes together ─────────────────────────────────────────────────────────────────

/**
 * The dataset columns a cut is for a measure: one, or the date of each of its tables for the common
 * date. `null` if nothing joins them; `undefined` if the model does not say.
 */
export function cutColumns(
  model: EditorModel,
  measure: EditorModelField,
  cut: EditorModelField,
): readonly { readonly datasetId: string; readonly column: string }[] | null | undefined {
  const said = measure.cuts?.[cut.name];
  if (said !== undefined) return said;
  // What the model declares of its own pieces is all there is to know of them.
  if (cut.own === undefined && measure.own === undefined && measure.page === undefined) {
    return measure.cuts === undefined ? undefined : null;
  }
  if (measure.tables === undefined || model.tables === undefined) return undefined;
  const tables = measure.tables.map((name) => model.tables?.find((one) => one.name === name));
  if (tables.length === 0) return null;
  const at = (table: string, column: string) => {
    const found = model.tables?.find((one) => one.name === table);
    return found === undefined ? [] : [{ datasetId: found.datasetId, column }];
  };
  if (cut.levelRequired) {
    const dates = tables.flatMap((one) => (one?.date ? at(one.name, one.date) : []));
    return dates.length === tables.length ? dates : null;
  }
  const [source] = cut.columns ?? [];
  if (source === undefined) return null;
  const reached = tables.every(
    (one) => one?.name === source.table || one?.reaches?.includes(source.table) === true,
  );
  return reached ? at(source.table, source.column) : null;
}

/** Whether they can be in the same chart: a measure and a cut that nothing joins cannot. */
export function goTogether(model: EditorModel, a: EditorModelField, b: EditorModelField): boolean {
  if (a.role === b.role) return true;
  const [measure, cut] = a.role === "measure" ? [a, b] : [b, a];
  return cutColumns(model, measure, cut) !== null;
}

/** The date a measure is followed by, and the column that brings it if the model does not declare it. */
export interface FollowedBy {
  readonly dimension: string;
  /** How often it can be cut. */
  readonly levels: readonly string[];
  readonly columns?: Readonly<Record<string, OwnColumn>>;
}

/**
 * The common date if it reaches every table of the measure; if not, a date of the tables it reads:
 * one the model declares or, without any, the first of their columns. `null`: nothing says when each
 * thing happened. The date of another table it reaches says when something else did.
 */
export function followedBy(model: EditorModel, measure: EditorModelField): FollowedBy | null {
  const reads = (table: string | undefined) =>
    table !== undefined && measure.tables?.includes(table) === true;
  const dates = model.fields.filter(
    (one) => one.role === "dimension" && one.levels.length > 0 && one.hidden !== true,
  );
  const declared = [
    ...dates.filter((one) => one.levelRequired),
    ...dates.filter((one) => !one.levelRequired && reads(one.columns?.[0]?.table)),
  ].find((one) => goTogether(model, measure, one));
  const levelsOf = ({ levels }: EditorModelField) => levels.map((one) => one.name);
  if (declared !== undefined) return { dimension: declared.name, levels: levelsOf(declared) };
  for (const table of model.tables ?? []) {
    if (!reads(table.name)) continue;
    for (const column of table.columns ?? []) {
      if (!isDate(column) || column.hidden === true) continue;
      const { model: brought, field } = bringing(model, { table, column }, null);
      if (!goTogether(brought, measure, field)) continue;
      return {
        dimension: field.name,
        levels: levelsOf(field),
        ...columnsOf([field.name], brought),
      };
    }
  }
  return null;
}

// ── In a slot ──────────────────────────────────────────────────────────────────────────

/** The ways to use a column in a slot, the proposed one first. Empty: it has no place there. */
export function usesFor(
  slot: Pick<EditorSlot, "roles" | "types">,
  model: EditorModel,
  loose: Loose,
): readonly LooseUse[] {
  const { table, column } = loose;
  const fits = (use: LooseUse) => fitsModelSlot(slot, ownField(loose, use, ""));
  if (column === null) return fits("count_rows") ? ["count_rows"] : [];
  const uses = aggregationsFor(slot, column.type).filter(fits);
  // As the model already calculates it; if not, a number that can be added up is, and what cannot be
  // separated by in this slot is counted.
  const measured = isDeclaredMeasure(column) || !uses.includes(null);
  const first =
    saidCalculation(model, table.name, column.name) ?? (measured ? usualCalculation(column) : null);
  return uses.includes(first) ? [first, ...uses.filter((one) => one !== first)] : uses;
}

/**
 * How often a date of its own starts being cut: by month, like the common date, except in a table,
 * which shows each one. `null`: it is not one, or it is chosen by whoever places it.
 */
export function startLevel(
  slot: Pick<EditorSlot, "roles" | "types">,
  field: EditorModelField,
): string | null {
  if (field.own?.kind !== "dimension" || slot.roles.length > 1) return null;
  return levelsFor(slot, field).some((level) => level.name === "month") ? "month" : null;
}

/** How a figure of that column is calculated while nobody says it: as the model does or, if not, as usual. */
export const calculationFor = (
  model: EditorModel,
  table: string,
  column: EditorColumn,
): Aggregation => saidCalculation(model, table, column.name) ?? usualCalculation(column);

/** How a measure of the model already calculates that column. */
function saidCalculation(model: EditorModel, table: string, column: string): Aggregation | null {
  for (const { calculation, own } of model.fields) {
    if (own !== undefined || calculation?.kind !== "aggregate") continue;
    const { agg } = calculation;
    if (calculation.table === table && calculation.column === column && agg !== "count_rows") {
      return agg;
    }
  }
  return null;
}

/** Whether the column only joins its table with another. */
export const isJoin = (model: EditorModel, { table, column }: Loose): boolean =>
  (model.joins ?? []).some((one) => one.table === table.name && one.column === column?.name);

/** What a column is for when nobody said a slot. One that joins two tables identifies its rows. */
export const looseRole = (model: EditorModel, loose: Loose): "measure" | "dimension" =>
  loose.column === null ? "measure" : isJoin(model, loose) ? "dimension" : columnRole(loose.column);

/**
 * In which turn what separates a chart is proposed, the lowest first. `near`: the tables of what it
 * already shows. Its own date goes first, then the names of what describes its rows (a place), then its
 * own names, which are often the number of each ticket, as many as there are rows, and then the rest.
 * `named`: what is asked for is told apart by its name, so dates go last. Without anything shown yet,
 * the order is that of the model.
 */
export function proposalTurns(
  model: EditorModel,
  near: ReadonlySet<string>,
  named: boolean,
): (one: { readonly tables: readonly string[]; readonly date: boolean }) => number {
  if (near.size === 0) return ({ date }) => (named && date ? 1 : 0);
  const shown = (model.tables ?? []).filter(({ name }) => near.has(name));
  const described = new Set(shown.flatMap(({ reaches = [] }) => reaches));
  return ({ tables, date }) => {
    const ours = tables.some((table) => near.has(table));
    if (date) return (named ? 4 : 0) + (ours ? 0 : 4);
    return tables.some((table) => described.has(table)) ? 1 : ours ? 2 : 3;
  };
}

/**
 * The columns that can complete a chart without asking, the preferred first: to separate by, what is
 * not a number, by its turn (`proposalTurns`); to measure, what its table says can be added up and,
 * without any, how many rows there are, first of the tables of what the chart already shows (`near`).
 */
export function proposals(
  model: EditorModel,
  role: "measure" | "dimension",
  near: ReadonlySet<string>,
  named = false,
): readonly Loose[] {
  const tables = model.tables ?? [];
  const ordered = [
    ...tables.filter((one) => near.has(one.name)),
    ...tables.filter((one) => !near.has(one.name)),
  ];
  const all = ordered
    .flatMap((table) => (table.columns ?? []).map((column) => ({ table, column })))
    .filter((one) => one.column.hidden !== true && !isJoin(model, one));
  if (role === "measure") {
    const rows = ordered
      .filter((table) => table.columns !== undefined)
      .map((table) => ({ table, column: null }));
    return [...all.filter((one) => isDeclaredMeasure(one.column)), ...rows];
  }
  const turn = proposalTurns(model, near, named);
  const turnOf = ({ table, column }: (typeof all)[number]) =>
    turn({ tables: [table.name], date: isDate(column) });
  return [
    ...all.filter((one) => !isNumeric(one.column)).toSorted((a, b) => turnOf(a) - turnOf(b)),
    ...all.filter((one) => isNumeric(one.column) && one.column.role === "dimension"),
  ];
}
