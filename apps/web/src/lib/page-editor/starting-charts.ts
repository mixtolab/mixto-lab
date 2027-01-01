/**
 * The charts a page that is still empty starts with (ADR 0369): each type says which question it
 * answers, and here the data at hand go in it. It names no type and no subject. What the data say when
 * they arrive counts too: a chart that says nothing leaves its place to another one.
 */
import type { StartingQuestion, WidgetResult } from "@mixto/widgets";
import {
  columnRole,
  type EditorColumn,
  isDate,
  isDeclaredMeasure,
  isNumeric,
  usualCalculation,
} from "./column-use";
import { isRecord } from "./document";
import { addWidget, type FieldPick, fitsSlot, missingSlots, pickOf } from "./insert-widget";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorSlot,
  EditorWidgetType,
} from "./model";
import { levelsFor } from "./model-slots";
import { hasMeasure, type ModelChoice, missingModelSlots, withField } from "./model-widget";
import { goTogether, isJoin, type Loose } from "./own-columns";
import { type DataSource, entering } from "./place-field";

/** How many are proposed at once. */
export const STARTING_CHARTS = 6;

// ── What the data have ─────────────────────────────────────────────────────────────────

/** Something to put in a chart: a column of a table, or what a model has. */
type Piece =
  | { readonly from: "dataset"; readonly column: EditorColumn; readonly counted?: true }
  | { readonly from: "model"; readonly field: EditorModelField }
  | ({ readonly from: "loose" } & Loose);

interface Candidate {
  readonly key: string;
  readonly piece: Piece;
  /** Of a figure: whether its parts add up to its total. */
  readonly adds?: boolean;
}

interface Pool {
  readonly dates: readonly Candidate[];
  readonly names: readonly Candidate[];
  readonly measures: readonly Candidate[];
}

const looseKey = ({ table, column }: Loose) =>
  column === null ? `${table.name}.*` : `${table.name}.${column.name}`;

function datasetPool(dataset: EditorDataset): Pool {
  const seen = dataset.columns.filter((column) => column.hidden !== true);
  const as = (column: EditorColumn): Candidate => ({
    key: column.name,
    piece: { from: "dataset", column },
  });
  const names = seen.filter((column) => columnRole(column) === "dimension" && !isDate(column));
  return {
    dates: seen.filter(isDate).map(as),
    names: [...names.filter((one) => !isNumeric(one)), ...names.filter(isNumeric)].map(as),
    measures: seen
      .filter(isDeclaredMeasure)
      .map((one) => ({ ...as(one), adds: usualCalculation(one) === "sum" })),
  };
}

/**
 * Of several tables on their own, the one with most to say: something that advances, figures and
 * names to compare them by. Among equals, the first one.
 */
export function tellsMost(datasets: readonly EditorDataset[]): EditorDataset | undefined {
  const score = (dataset: EditorDataset) => {
    const { dates, names, measures } = datasetPool(dataset);
    return Math.min(1, dates.length) * 3 + Math.min(3, measures.length) + Math.min(2, names.length);
  };
  const scored = datasets.map((dataset) => ({ dataset, score: score(dataset) }));
  return scored.sort((a, b) => b.score - a.score)[0]?.dataset;
}

const ADDS: ReadonlySet<string> = new Set(["sum", "count", "count_rows"]);

/** What the model declares goes first; then the columns of its tables, and how many rows they have. */
function modelPool(model: EditorModel): Pool {
  const tables = model.tables ?? [];
  const declared = model.fields.filter((one) => one.own === undefined && one.hidden !== true);
  const said = new Set(
    declared
      .filter((one) => one.role === "dimension")
      .flatMap((one) => (one.columns ?? []).map((at) => `${at.table}.${at.column}`)),
  );
  const calculated = new Set(
    declared.flatMap(({ calculation }) =>
      calculation?.kind === "aggregate"
        ? [`${calculation.table}.${calculation.column ?? "*"}`]
        : [],
    ),
  );
  const loose = tables
    .flatMap((table) => (table.columns ?? []).map((column) => ({ table, column })))
    .filter((one) => one.column.hidden !== true && !isJoin(model, one));
  const asField = (field: EditorModelField): Candidate => ({
    key: field.name,
    piece: { from: "model", field },
    adds: field.calculation?.kind === "aggregate" && ADDS.has(field.calculation.agg),
  });
  const asLoose = (one: Loose): Candidate => ({
    key: looseKey(one),
    piece: { from: "loose", ...one },
    adds: one.column === null || usualCalculation(one.column) === "sum",
  });
  const cuts = declared.filter((one) => one.role === "dimension");
  const free = loose.filter(
    (one) => columnRole(one.column) === "dimension" && !said.has(looseKey(one)),
  );
  // A table others lead to says who or where each row is of: its names are what one compares.
  const reached = new Set(tables.flatMap((one) => one.reaches ?? []));
  const names = free.filter((one) => !isDate(one.column) && !isNumeric(one.column));
  const codes = free.filter((one) => isNumeric(one.column));
  // The rows that are counted are first those of the table that leads to the others.
  const counted = [...tables].sort((a, b) => (b.reaches?.length ?? 0) - (a.reaches?.length ?? 0));
  return {
    dates: [
      ...cuts.filter((one) => one.levels.length > 0).map(asField),
      ...free.filter((one) => isDate(one.column)).map(asLoose),
    ],
    names: [
      ...cuts.filter((one) => one.levels.length === 0 && !isNumeric(one)).map(asField),
      ...names.filter((one) => reached.has(one.table.name)).map(asLoose),
      ...names.filter((one) => !reached.has(one.table.name)).map(asLoose),
      ...cuts.filter((one) => one.levels.length === 0 && isNumeric(one)).map(asField),
      ...codes.map(asLoose),
    ],
    measures: [
      ...declared.filter((one) => one.role === "measure").map(asField),
      ...loose
        .filter((one) => isDeclaredMeasure(one.column) && !calculated.has(looseKey(one)))
        .map(asLoose),
      ...counted
        .filter((one) => one.columns !== undefined && !calculated.has(`${one.name}.*`))
        .map((table) => asLoose({ table, column: null })),
    ],
  };
}

// ── What has been seen of them ─────────────────────────────────────────────────────────

/** What the data that already arrived say, so as not to propose a chart that says nothing. */
export interface Seen {
  /** How many different values each cut has, by its key; a date, by its key and its level. */
  readonly counts: ReadonlyMap<string, number>;
  /** The figures that come empty or at zero. */
  readonly mute: ReadonlySet<string>;
  /** The charts that say nothing, or that could not be drawn. */
  readonly out: ReadonlySet<string>;
}

export const NOTHING_SEEN: Seen = { counts: new Map(), mute: new Set(), out: new Set() };

type Bounds = readonly [least: number, most: number];

/**
 * How many values of a cut each question reads well with: with one there is nothing to compare, and
 * with too many nothing is told apart.
 */
const DATES: Readonly<Partial<Record<StartingQuestion, Bounds>>> = {
  over_time: [3, 60],
  crossed: [3, 12],
};
const NAMES: Readonly<Partial<Record<StartingQuestion, Bounds>>> = {
  by_name: [2, 24],
  crossed: [2, 12],
  share: [2, 8],
  detail: [2, 200],
};
/** A date shown as it comes, one point for each. */
const RAW_DATES: Bounds = [3, 1500];

const within = (count: number | undefined, [least, most]: Bounds): boolean =>
  count === undefined || (count >= least && count <= most);

/** From the longest to the shortest: what a date can be cut by without anyone choosing it. */
const LADDER = ["year", "quarter", "month", "day"] as const;

const levelKey = (key: string, level: string) => `${key}@${level}`;

/**
 * How often a date is cut in that question: by month and, if what was seen says there are too few or
 * too many, by the next one. `null`: no level reads well.
 */
function levelIn(
  question: StartingQuestion,
  slot: EditorSlot,
  field: EditorModelField,
  key: string,
  seen: Seen,
): string | null {
  const names = levelsFor(slot, field).map((level) => level.name);
  const steps = LADDER.filter((level) => names.includes(level));
  const bounds = DATES[question];
  if (steps.length === 0 || bounds === undefined) return names[0] ?? null;
  const tried = new Set<string>();
  let at = Math.max(0, steps.indexOf("month"));
  for (;;) {
    const level = steps[at];
    if (level === undefined || tried.has(level)) return null;
    tried.add(level);
    const count = seen.counts.get(levelKey(key, level));
    if (within(count, bounds)) return level;
    at += (count ?? 0) < bounds[0] ? 1 : -1;
  }
}

/** How many figures of each name are seen side by side. */
const SHOWN = 3;

// ── A chart ────────────────────────────────────────────────────────────────────────────

/** Where a piece of data went, to know which column of the result is it. */
interface Placed {
  readonly slot: string;
  readonly index: number;
  readonly role: "measure" | "dimension";
  /** Its key and, of a date, its level. */
  readonly key: string;
  readonly bounds?: Bounds | undefined;
}

type Choice =
  | { readonly dataset: EditorDataset; readonly fields: Readonly<Record<string, FieldPick[]>> }
  | { readonly dataset: null; readonly model: ModelChoice };

export interface StartingChart {
  readonly key: string;
  readonly question: StartingQuestion;
  readonly type: EditorWidgetType;
  readonly choice: Choice;
  readonly placed: readonly Placed[];
}

type Role = Placed["role"];
interface Part {
  readonly one: Candidate;
  readonly role: Role;
}

/** The slot a part goes to: first one that still needs something. */
function slotFor(
  type: EditorWidgetType,
  count: (slot: string) => number,
  role: Role,
  fits: (slot: EditorSlot) => boolean,
): EditorSlot | undefined {
  const open = (type.data?.slots ?? []).filter(
    (slot) =>
      slot.min > 0 &&
      slot.goalOf === undefined &&
      slot.roles.includes(role) &&
      count(slot.name) < slot.max &&
      fits(slot),
  );
  return open.find((slot) => count(slot.name) < slot.min) ?? open[0];
}

interface Composed {
  readonly choice: Choice;
  readonly placed: readonly Placed[];
}

function fromDataset(
  question: StartingQuestion,
  type: EditorWidgetType,
  dataset: EditorDataset,
  parts: readonly Part[],
): Composed | null {
  const fields: Record<string, FieldPick[]> = {};
  const placed: Placed[] = [];
  const measured = parts.some((part) => part.role === "measure");
  for (const { one, role } of parts) {
    if (one.piece.from !== "dataset") return null;
    const { column, counted } = one.piece;
    const figures = placed.filter((at) => at.role === "measure").length;
    if (question === "detail" && figures === SHOWN) break;
    const slot = slotFor(
      type,
      (name) => fields[name]?.length ?? 0,
      role,
      (candidate) => fitsSlot(candidate, column),
    );
    if (slot === undefined) return null;
    const pick: FieldPick = counted
      ? { column: column.name, agg: "count" }
      : role === "dimension"
        ? { column: column.name, agg: null }
        : pickOf({ ...slot, roles: [role] }, column);
    const own = fields[slot.name] ?? [];
    fields[slot.name] = [...own, pick];
    placed.push({
      slot: slot.name,
      index: own.length,
      role,
      key: one.key,
      bounds:
        role === "measure" || !measured ? undefined : isDate(column) ? RAW_DATES : NAMES[question],
    });
  }
  const choice = { title: "", typeName: "", dataset, fields };
  if (missingSlots(type, choice).length > 0) return null;
  return { choice: { dataset, fields }, placed };
}

function fromModel(
  question: StartingQuestion,
  type: EditorWidgetType,
  model: EditorModel,
  parts: readonly Part[],
  seen: Seen,
): Composed | null {
  if (type.data?.model !== true) return null;
  let choice: ModelChoice = { model, picks: {}, levels: {}, currency: "" };
  const placed: Placed[] = [];
  for (const { one, role } of parts) {
    const { piece } = one;
    if (piece.from === "dataset") return null;
    // Of the figures of a table each one that does not go with the rest is passed over.
    const spare = question === "detail" && role === "measure";
    if (spare && placed.filter((at) => at.role === role).length === SHOWN) break;
    const datum =
      piece.from === "model"
        ? ({ kind: "model", model: choice.model, field: piece.field } as const)
        : ({ ...piece, kind: "loose", model: choice.model } as const);
    const slot = slotFor(
      type,
      (name) => choice.picks[name]?.length ?? 0,
      role,
      (candidate) => entering({ ...candidate, roles: [role] }, datum) !== null,
    );
    const brought = slot === undefined ? null : entering({ ...slot, roles: [role] }, datum);
    if (slot === undefined || brought === null) return null;
    const { field } = brought;
    const names = new Set(Object.values(choice.picks).flat());
    const beside = brought.model.fields.filter((other) => names.has(other.name));
    if (names.has(field.name) || !beside.every((other) => goTogether(model, other, field))) {
      if (spare) continue;
      return null;
    }
    const index = choice.picks[slot.name]?.length ?? 0;
    choice = withField(slot, choice, brought);
    let { key } = one;
    let bounds = role === "measure" ? undefined : NAMES[question];
    if (field.levels.length > 0) {
      const level = levelIn(question, slot, field, key, seen);
      if (level === null) return null;
      choice = { ...choice, levels: { ...choice.levels, [field.name]: level } };
      key = levelKey(key, level);
      bounds = DATES[question];
    }
    placed.push({ slot: slot.name, index, role, key, bounds });
  }
  if (missingModelSlots(type, choice).length > 0 || !hasMeasure(choice)) return null;
  return { choice: { dataset: null, model: choice }, placed };
}

// ── Which ones ─────────────────────────────────────────────────────────────────────────

/**
 * In which order the questions are asked, and with which name and which figure each one starts
 * looking: so that six charts of the same data do not say the same.
 */
const ASKED: readonly (readonly [StartingQuestion, name: number, measure: number])[] = [
  ["over_time", 0, 0],
  ["by_name", 0, 1],
  ["crossed", 1, 2],
  ["share", 1, 1],
  ["detail", 0, 0],
  ["over_time", 0, 2],
  // The ones that take the place of a question these data do not answer.
  ["by_name", 1, 0],
  ["over_time", 0, 1],
  ["by_name", 2, 2],
  ["share", 2, 0],
  ["over_time", 1, 2],
  ["by_name", 3, 0],
  ["figure", 0, 0],
  ["figure", 0, 1],
];

/** The list from that place on, and then what was before it. */
const from = <T>(list: readonly T[], at: number): readonly T[] => {
  const start = list.length === 0 ? 0 : at % list.length;
  return [...list.slice(start), ...list.slice(0, start)];
};

/** How far it is looked into: a table with a hundred columns proposes with the first ones. */
const LOOKED = 12;

/** What to put in a chart that answers that question, the preferred first. */
function* partsFor(
  question: StartingQuestion,
  pool: Pool,
  names: readonly Candidate[],
  measures: readonly Candidate[],
  dated: boolean,
): Generator<readonly Part[]> {
  const cut = (one: Candidate): Part => ({ one, role: "dimension" });
  const measure = (one: Candidate): Part => ({ one, role: "measure" });
  const most = question === "detail" ? LOOKED : 1;
  /** Figures for that cut; without any in the table, how many rows each value of the cut has. */
  const measured = (cuts: readonly Candidate[]): readonly (readonly Part[])[] => {
    if (measures.length > 0) {
      return measures.map((_, i) => from(measures, i).slice(0, most).map(measure));
    }
    const [first] = cuts;
    if (first?.piece.from !== "dataset") return [];
    return [[measure({ ...first, adds: true, piece: { ...first.piece, counted: true } })]];
  };
  // A table without figures is seen as it comes: its rows are the detail.
  if (question === "detail" && measures.length === 0) {
    const [first, ...rest] = [...pool.dates.slice(0, 1), ...names];
    if (first?.piece.from === "dataset") yield [first, ...rest].slice(0, SHOWN).map(cut);
    return;
  }
  const cuts: (readonly Candidate[])[] = [];
  if (question === "figure") cuts.push([]);
  else if (question === "over_time") cuts.push(...pool.dates.map((one) => [one]));
  else if (question === "crossed") {
    // Along the top goes what advances; if nothing does, another name.
    if (dated) cuts.push(...pool.dates.flatMap((date) => names.map((one) => [date, one])));
    cuts.push(...names.flatMap((one, i) => names.slice(i + 1).map((other) => [one, other])));
  } else cuts.push(...names.map((one) => [one]));
  for (const one of cuts) for (const figures of measured(one)) yield [...one.map(cut), ...figures];
}

/** Whether what was seen of its data lets it say something. */
const stands = ({ key, placed }: Pick<StartingChart, "key" | "placed">, seen: Seen): boolean =>
  !seen.out.has(key) &&
  placed.every((one) =>
    one.role === "measure"
      ? !seen.mute.has(one.key)
      : one.bounds === undefined || within(seen.counts.get(one.key), one.bounds),
  );

/** The charts to start with, in the order they are asked for. */
export function startingCharts(
  source: DataSource,
  types: readonly EditorWidgetType[],
  seen: Seen = NOTHING_SEEN,
): readonly StartingChart[] {
  const pool = source.kind === "model" ? modelPool(source.model) : datasetPool(source.dataset);
  const all: Pool = {
    dates: pool.dates.slice(0, LOOKED),
    names: pool.names.slice(0, LOOKED),
    measures: pool.measures.slice(0, LOOKED),
  };
  const out: StartingChart[] = [];
  const taken = new Set<string>();
  for (const [question, name, figure] of ASKED) {
    if (out.length === STARTING_CHARTS) break;
    const type = types.find((one) => one.starts?.question === question);
    if (type === undefined) continue;
    const usable = all.measures.filter(
      (one) => !seen.mute.has(one.key) && (question !== "share" || one.adds === true),
    );
    // Only what adds up has parts; a table without figures still has how many rows there are.
    if (usable.length === 0 && all.measures.length > 0) continue;
    const parts = partsFor(
      question,
      all,
      from(all.names, name),
      from(usable, figure),
      source.kind === "model",
    );
    for (const one of parts) {
      const composed =
        source.kind === "model"
          ? fromModel(question, type, source.model, one, seen)
          : fromDataset(question, type, source.dataset, one);
      if (composed === null) continue;
      const data = composed.placed.map((at) => at.key).join("|");
      const key = `${type.type}|${data}`;
      // The same data are not drawn twice, although they answer two questions.
      if (taken.has(data) || !stands({ key, placed: composed.placed }, seen)) continue;
      taken.add(data);
      out.push({ key, question, type, ...composed });
      break;
    }
  }
  return out;
}

/**
 * The ones that are proposed now, with each one that stays where it was: only the place of one that
 * left is taken.
 */
export function inPlace(
  before: readonly StartingChart[],
  now: readonly StartingChart[],
): readonly StartingChart[] {
  const keys = new Set(now.map((one) => one.key));
  const stayed = new Set(before.filter((one) => keys.has(one.key)).map((one) => one.key));
  const arrived = now.filter((one) => !stayed.has(one.key));
  const kept = before.flatMap((one) => {
    if (stayed.has(one.key)) return [now.find((other) => other.key === one.key) ?? one];
    const next = arrived.shift();
    return next === undefined ? [] : [next];
  });
  return [...kept, ...arrived];
}

// ── What its data say ──────────────────────────────────────────────────────────────────

/** From this share of values that say something on, a chart says something. */
const ENOUGH = 0.5;
/** Names that differ less than this say that none is more than another. */
const APART = 0.05;
/** A line that crosses its whole height more times than this is seen as a stain. */
const CROSSES = 60;

const figureOf = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const named: ReadonlySet<StartingQuestion> = new Set(["by_name", "share"]);

/** How far apart the figures are, over the largest one. */
function spreadOf(figures: readonly (number | null)[]): number {
  const numbers = figures.map((value) => value ?? 0);
  const [least, most] = [Math.min(...numbers), Math.max(...numbers)];
  const size = Math.max(Math.abs(least), Math.abs(most));
  return size === 0 ? 0 : (most - least) / size;
}

/** How many times a line crosses its own height, up and down, from its first point to its last. */
function crossings(figures: readonly (number | null)[]): number {
  const numbers = figures.flatMap((value) => (value === null ? [] : [value]));
  const height = Math.max(...numbers) - Math.min(...numbers);
  const walked = numbers.reduce(
    (sum, value, at) => sum + Math.abs(value - (numbers[at - 1] ?? value)),
    0,
  );
  return height > 0 ? walked / height : 0;
}

/** What is known after its data arrive; the same object if nothing changes what is proposed. */
export function sawData(seen: Seen, chart: StartingChart, result: WidgetResult): Seen {
  const counts = new Map(seen.counts);
  const mute = new Set(seen.mute);
  const out = new Set(seen.out);
  const valuesOf = ({ slot, index }: Placed): readonly unknown[] => {
    const name = result.slots[slot]?.[index];
    const at = result.columns.findIndex((column) => column.name === name);
    return at === -1 ? [] : result.rows.map((row) => row[at]);
  };
  if (result.rows.length === 0) out.add(chart.key);
  for (const one of chart.placed) {
    const values = valuesOf(one);
    if (one.role === "dimension") {
      // Seen as it comes, what arrives are rows: they do not say how many values it has.
      if (one.bounds === undefined) continue;
      const different = new Set(values.filter((value) => value !== null).map(String)).size;
      // What arrived cut has more than what is seen.
      counts.set(one.key, result.truncated ? Number.POSITIVE_INFINITY : different);
      continue;
    }
    const figures = values.map(figureOf);
    const telling = figures.filter((value) => value !== null && value !== 0).length;
    if (telling === 0 && figures.length > 0) mute.add(one.key);
    if (chart.question === "detail") continue;
    const few = telling / Math.max(1, figures.length) < ENOUGH && chart.question !== "crossed";
    const flat =
      figures.length > 1 && spreadOf(figures) < (named.has(chart.question) ? APART : 1e-9);
    // A part of a total is never less than nothing.
    const negative = chart.question === "share" && figures.some((value) => (value ?? 0) < 0);
    const stain = chart.question === "over_time" && crossings(figures) > CROSSES;
    if (few || flat || negative || stain) out.add(chart.key);
  }
  const known =
    out.size === seen.out.size &&
    mute.size === seen.mute.size &&
    counts.size === seen.counts.size &&
    [...counts].every(([key, count]) => seen.counts.get(key) === count);
  return known ? seen : { counts, mute, out };
}

/** It could not be read: it is not proposed again. */
export const leftOut = (seen: Seen, { key }: StartingChart): Seen =>
  seen.out.has(key) ? seen : { ...seen, out: new Set([...seen.out, key]) };

/** Whether it goes on being proposed with what is known now. */
export const stillStands = (chart: StartingChart, seen: Seen): boolean => stands(chart, seen);

// ── In the page ────────────────────────────────────────────────────────────────────────

type Dict = Record<string, unknown>;
const record = (value: unknown): Dict => (isRecord(value) ? value : {});

export interface StartingCatalog {
  readonly types: readonly EditorWidgetType[];
  readonly datasets: readonly EditorDataset[];
  readonly models: readonly EditorModel[];
  /** What a chart says of itself while nobody names it. */
  readonly titleOf: (type: EditorWidgetType, widget: Dict, source: DataSource) => string | null;
  /** The name of the type, for the options that cannot be without a text. */
  readonly nameOf: (type: EditorWidgetType) => string;
}

/** The page with that chart, and which one it is. */
export function withStartingChart(
  document: DocumentObject,
  { type, choice }: StartingChart,
  { types, datasets, models, titleOf, nameOf }: StartingCatalog,
): { readonly document: DocumentObject; readonly id: string } {
  const own =
    choice.dataset === null
      ? { dataset: null, fields: {}, model: choice.model }
      : { dataset: choice.dataset, fields: choice.fields };
  const before = new Set(
    (Array.isArray(document.widgets) ? document.widgets : []).map((one) => record(one).id),
  );
  const asked = { ...own, title: "", typeName: nameOf(type) };
  const next = addWidget(document, type, asked, types, { datasets, models });
  const widgets = (Array.isArray(next.widgets) ? next.widgets : []).map(record);
  const made = widgets.find((one) => !before.has(one.id)) ?? {};
  made.options = { ...record(made.options), ...type.starts?.options };
  const source: DataSource =
    choice.dataset === null
      ? { kind: "model", model: choice.model.model }
      : { kind: "dataset", dataset: choice.dataset };
  const title = titleOf(type, made, source);
  if (title !== null) made.title = title.slice(0, 200);
  next.widgets = widgets;
  return { document: next, id: String(made.id) };
}

/** Three in a row on a computer, two on a tablet and one on a phone, all of the same height. */
const ACROSS = { phone: 12, tablet: 6, desktop: 4 } as const;

/** A page with only those charts, each one with the name it is given. */
export function startingPage(
  document: DocumentObject,
  charts: readonly StartingChart[],
  idOf: (chart: StartingChart) => string,
  catalog: StartingCatalog,
): DocumentObject {
  const empty: DocumentObject = { ...document, widgets: [] };
  const tall = Math.max(3, ...charts.map(({ type }) => type.minSizes.desktop.h));
  const box = (screen: keyof typeof ACROSS, index: number) => {
    const w = ACROSS[screen];
    const across = 12 / w;
    return { x: (index % across) * w, y: Math.floor(index / across) * tall, w, h: tall };
  };
  return charts.reduce<DocumentObject>((page, chart, index) => {
    const { document: next, id } = withStartingChart(page, chart, catalog);
    const widgets = (Array.isArray(next.widgets) ? next.widgets : []).map(record);
    const made = widgets.find((one) => one.id === id);
    if (made !== undefined) {
      made.id = idOf(chart);
      made.layout = {
        phone: box("phone", index),
        tablet: box("tablet", index),
        desktop: box("desktop", index),
      };
    }
    return { ...next, widgets };
  }, empty);
}
