/**
 * The engine of a data model (ADR 0225, 0227 and 0237): it receives a question and delivers
 * columns, rows and warnings. Each fact table is aggregated alone at its source and here the
 * results are joined by the cut columns, ordered and cut.
 */
import type { CommonType, CommonValue } from "@mixto/connectors";
import { AppError, type ComparedPart, isAppError } from "@mixto/core";
import {
  type DataModelAnswer,
  type DataModelAnswerColumn,
  type DataModelNotice,
  isFormulaMeasure,
  measureDivides,
  ownDateKey,
  readsOwnDate,
  usesComparison,
  validateDataModelQuestion,
} from "@mixto/core/data-model";
import {
  type FormulaNode,
  type FormulaSummaryReader,
  planFormulas,
  writeValue,
} from "@mixto/core/formula";
import { compareValues } from "../compare-variation";
import { hasTooManyValues } from "../compile";
import { orderingOf, valueKey } from "../shape-values";
import { atOnce } from "./at-once";
import { type ComparedPeriod, comparedLabels, comparedPeriod } from "./compared";
import { type CutOrder, cutOrders } from "./cut-order";
import { Engine, OtherPlace, StaleRange } from "./engine-context";
import { modelError, questionError } from "./errors";
import {
  type ColumnShape,
  type FactPlan,
  levelOf,
  type MeasureOutcome,
  type MeasurePlan,
  planFact,
  planMeasure,
  planSummary,
  type Restrictions,
  restrictionsFor,
  separate,
  type Unavailable,
  usedPaths,
} from "./fact";
import { type MeasureResult, type MeasureRow, photoMode, runGroup } from "./fact-query";
import {
  type FormulaRequest,
  type FormulaResult,
  finishFormula,
  type Leaf,
  measureTag,
  type NeededTotal,
  questionCuts,
  readFormula,
  type Separation,
  separated,
  separationOf,
} from "./formulas";
import { type Prepared, prepare } from "./prepare";
import { joinSets, readSets, type SetAnswer } from "./sets";
import { spotKey } from "./source";
import type { ModelEngineInput } from "./types";

/** The totals of a table that can be calculated in the same statements. */
interface Group {
  readonly fact: FactPlan;
  readonly restrictions: Restrictions;
  readonly plans: MeasurePlan[];
  /** With all the cuts of the question. If not, it is a `TOTAL`. */
  readonly whole: boolean;
}

const COUNTS: ReadonlySet<string> = new Set(["count", "count_distinct", "count_rows"]);

/** A total and its cuts: what is asked of the source a single time, whichever measures use it. */
interface Slot {
  readonly fact: FactPlan;
  readonly cuts: readonly number[];
  readonly outcome: MeasureOutcome;
}

/**
 * Which totals go together: same period, same cuts, same sets, same moment of the snapshot and same
 * currency.
 */
function signature(plan: MeasurePlan, { cuts, fact }: Slot): string {
  const { currency, converts } = plan;
  // A currency that is the same in every row changes nothing of what is read, unless it is converted: an
  // amount and a count of the same rows come from the same statement.
  const fixed = converts ? (currency?.kind === "fixed" ? currency.currency : null) : null;
  const source =
    currency?.kind === "columns" ? [currency.columns.map(spotKey), currency.fallback] : fixed;
  const moved = fact.compared !== null;
  return JSON.stringify([cuts, moved, fact.sets, plan.table, photoMode(plan), converts, source]);
}

const slotKey = ({ leaf, cuts, compared, apart }: NeededTotal) =>
  JSON.stringify([leaf, cuts, compared, apart ?? null]);

/**
 * A figure that is delivered: that of a measure of the question, or the same in the other period
 * (`moved`).
 */
interface Want {
  readonly name: string;
  readonly moved: boolean;
}
const wantKey = ({ name, moved }: Want) => JSON.stringify([name, moved]);

/**
 * The figures of the question. A measure that already looks at the other period is not compared
 * again.
 */
function wantsOf({ period, prepared: { model, question } }: Engine): Want[] {
  return question.measures.flatMap((name) => [
    { name, moved: false },
    ...(period === null || usesComparison(model, name) ? [] : [{ name, moved: true }]),
  ]);
}

/** One of those figures, already resolved. */
type Asked =
  | { readonly kind: "aggregate"; readonly slot: string; readonly plan: MeasurePlan }
  | {
      readonly kind: "formula";
      readonly slots: readonly string[];
      /** Those that go with all the cuts of the question. */
      readonly whole: readonly string[];
      readonly result: FormulaResult;
    }
  | { readonly kind: "unavailable"; readonly unavailable: Unavailable }
  | { readonly kind: "restricted" };

interface Planned {
  readonly wants: readonly Want[];
  readonly groups: readonly Group[];
  /** By `wantKey`. */
  readonly asked: ReadonlyMap<string, Asked>;
  readonly slots: ReadonlyMap<string, Slot>;
  readonly facts: readonly FactPlan[];
  readonly plans: ReadonlyMap<string, MeasurePlan>;
  /** The measures that do not bring everything behind them. */
  readonly restricted: ReadonlySet<string>;
}

/** Up to where each table is compared, when it is not where the question says (ADR 0470). */
interface Reach {
  /** Those that are not, because they have rows of days that have not arrived. */
  readonly late: ReadonlySet<string>;
  /** Those whose data have not arrived up to today: the other period stops where they do. */
  readonly short: ReadonlyMap<string, ComparedPeriod>;
}

function plan(
  engine: Engine,
  { late, short }: Reach = { late: new Set(), short: new Map() },
): Planned {
  const { prepared } = engine;
  const { model, question } = prepared;
  const all = question.by.map((_, at) => at);
  const isWhole = (cuts: readonly number[]) => cuts.length === all.length;
  const facts = new Map<string, FactPlan>();
  const factOf = (table: string, { cuts, compared }: NeededTotal, own: readonly string[]) => {
    const sets = joinSets(question.sets, own);
    const key = JSON.stringify([table, cuts, compared, sets]);
    const fact =
      facts.get(key) ??
      planFact(engine, table, cuts, compared ? (short.get(table) ?? engine.period) : null, sets);
    facts.set(key, fact);
    return fact;
  };
  const slots = new Map<string, Slot>();
  const need = (total: NeededTotal, leaf: Leaf): MeasureOutcome => {
    const key = slotKey(total);
    const known = slots.get(key);
    if (known !== undefined) return known.outcome;
    const { cuts } = total;
    const fact = factOf(leaf.table, total, leaf.sets);
    if (total.compared && late.has(leaf.table)) {
      const unavailable = { reason: "after_today", name: null } as const;
      const outcome = { kind: "unavailable", unavailable } as const;
      slots.set(key, { fact, cuts, outcome });
      return outcome;
    }
    const planned =
      leaf.kind === "measure"
        ? planMeasure(engine, fact, leaf.name, key)
        : planSummary(engine, fact, leaf.summary, key);
    const outcome =
      total.apart === undefined ? planned : separate(engine, fact, planned, total.apart);
    slots.set(key, { fact, cuts, outcome });
    return outcome;
  };

  // ── Which totals each measure asks for ──
  const wanted = new Map<
    string,
    | { readonly kind: "unavailable"; readonly unavailable: Unavailable }
    | {
        readonly kind: "ok";
        readonly formula: FormulaRequest | null;
        readonly totals: readonly NeededTotal[];
        readonly separation: Separation;
      }
  >();
  const wants = wantsOf(engine);
  for (const want of wants) {
    const { name, moved } = want;
    const at = wantKey(want);
    const measure = model.measures[name];
    if (measure === undefined) throw modelError("unknown_name", { name });
    if (!isFormulaMeasure(measure)) {
      const sets = joinSets(measure.sets);
      const total = { leaf: measureTag(name, sets), cuts: all, compared: moved };
      need(total, { kind: "measure", table: measure.table, name, sets });
      const separation = { kind: "none" } as const;
      wanted.set(at, { kind: "ok", formula: null, totals: [total], separation });
      continue;
    }
    const read = readFormula(engine, name);
    if (read.kind === "unavailable") {
      wanted.set(at, read);
      continue;
    }
    const { request } = read;
    const { leaves } = request;
    const own = request.totals.map((total) => (moved ? { ...total, compared: true } : total));
    // A formula that only asks for totals, or figures of the other period, still needs to know which rows
    // the response has.
    const totals = own.some(({ cuts, compared }) => isWhole(cuts) && compared === moved)
      ? own
      : [...own, ...own.map(({ leaf }) => ({ leaf, cuts: all, compared: moved }))];
    let refused: Unavailable | null = null;
    const found = new Map<string, MeasurePlan>();
    const needed = (total: NeededTotal): MeasureOutcome => {
      const leaf = leaves.get(total.leaf);
      if (leaf === undefined) throw modelError("unknown_name", { name });
      const outcome = need(total, leaf);
      if (outcome.kind === "unavailable") refused ??= outcome.unavailable;
      if (outcome.kind === "ok") found.set(total.leaf, outcome.plan);
      return outcome;
    };
    for (const total of totals) {
      const outcome = needed(total);
      // Taking from a snapshot its time cut would add those of several days.
      if (outcome.kind !== "ok") continue;
      const { overTime, table } = outcome.plan;
      const dropped = all.filter((at) => !total.cuts.includes(at));
      // And accumulating snapshots along the dates, too.
      const summed = request.accumulated.has(total.leaf) ? all : dropped;
      if (overTime !== undefined && summed.some((at) => cutsTime(engine, table, at))) {
        refused ??= { reason: "not_additive_over_time", name: null };
      }
    }
    // Separated by currency, all its totals look at the same rows: also those that are not money.
    const separation = separationOf(request, found);
    const asked = totals.map((total) => separated(total, separation));
    for (const total of asked) needed(total);
    wanted.set(
      at,
      refused === null
        ? { kind: "ok", formula: request, totals: asked, separation }
        : { kind: "unavailable", unavailable: refused },
    );
  }

  // ── Which rows belong to whoever asks ──
  const denied = new Set<string>();
  const partial = new Set<string>();
  const restrictionsOf = new Map<string, Restrictions>();
  for (const table of new Set([...slots.values()].map(({ fact }) => fact.table.name))) {
    const own = [...slots].filter(([, { fact }]) => fact.table.name === table);
    const sound = own.flatMap(([key, { fact, outcome }]) =>
      outcome.kind === "ok" ? [{ key, fact, plan: outcome.plan }] : [],
    );
    const [first] = sound;
    if (first === undefined) continue;
    // A `TOTAL` looks at the same rows as the figure divided by it: the paths of all are demanded.
    const used = [...new Set(sound.map(({ fact }) => fact))].flatMap((fact) =>
      usedPaths(
        fact,
        sound.flatMap((one) => (one.fact === fact ? [one.plan] : [])),
      ),
    );
    const restrictions = restrictionsFor(engine, first.fact, used);
    if (restrictions !== null) restrictionsOf.set(table, restrictions);
    const rates = model.rates === undefined ? undefined : prepared.tables.get(model.rates.table);
    for (const { key, plan } of sound) {
      if (restrictions === null) {
        denied.add(key);
        continue;
      }
      const held = plan.converts && (rates?.decision?.rows.kind ?? "all") !== "all";
      if (
        held ||
        restrictions.none ||
        restrictions.paths.length > 0 ||
        restrictions.calendar.length > 0
      ) {
        partial.add(key);
      }
    }
  }

  // ── What of each measure is delivered ──
  const asked = new Map<string, Asked>();
  const plans = new Map<string, MeasurePlan>();
  const restricted = new Set<string>();
  const formulas: FormulaNode[] = [];
  for (const one of wants) {
    const { name } = one;
    const at = wantKey(one);
    const want = wanted.get(at);
    if (want === undefined) continue;
    const keys = want.kind === "ok" ? want.totals.map(slotKey) : [];
    const outcomes = keys.flatMap((key) => slots.get(key) ?? []);
    const hidden =
      keys.some((key) => denied.has(key)) ||
      outcomes.some(
        ({ outcome, fact }) =>
          outcome.kind === "restricted" ||
          // Without knowing what is in a set, a figure of it would say something of what is not seen.
          fact.sets.some((set) => engine.sets.found.get(set)?.kind === "restricted"),
      );
    if (want.kind === "unavailable") {
      asked.set(at, want);
      continue;
    }
    if (hidden) {
      asked.set(at, { kind: "restricted" });
      restricted.add(name);
      continue;
    }
    const byLeaf = new Map<string, MeasurePlan>();
    let refused: Unavailable | null = null;
    want.totals.forEach(({ leaf }, i) => {
      const outcome = outcomes[i]?.outcome;
      if (outcome?.kind === "ok") byLeaf.set(leaf, outcome.plan);
      else if (outcome?.kind === "unavailable") refused ??= outcome.unavailable;
    });
    if (refused !== null) {
      asked.set(at, { kind: "unavailable", unavailable: refused });
      continue;
    }
    const [slot = ""] = keys;
    if (want.formula === null) {
      const [plan] = byLeaf.values();
      if (plan === undefined) throw modelError("unknown_name", { name });
      asked.set(at, { kind: "aggregate", slot, plan });
    } else {
      const result = finishFormula(engine, want.formula, byLeaf, want.separation);
      if ("reason" in result) {
        asked.set(at, { kind: "unavailable", unavailable: result });
        continue;
      }
      const whole = want.totals.filter(({ cuts }) => isWhole(cuts)).map(slotKey);
      asked.set(at, { kind: "formula", slots: keys, whole, result });
      formulas.push(want.formula.formula);
    }
    if (keys.some((key) => partial.has(key))) restricted.add(name);
    for (const key of keys) {
      const outcome = slots.get(key)?.outcome;
      if (outcome?.kind === "ok") plans.set(key, outcome.plan);
    }
  }
  // Each formula fits; whether they all fit together is looked at here.
  const together = planFormulas(formulas, questionCuts(engine));
  if (!together.ok) {
    throw modelError("formula_too_large", { what: together.what, maximum: together.maximum });
  }

  // Only what a delivered measure uses.
  const groups = new Map<string, Group>();
  for (const [key, plan] of plans) {
    const slot = slots.get(key);
    const restrictions = restrictionsOf.get(plan.table);
    if (slot === undefined || restrictions === undefined) continue;
    const at = signature(plan, slot);
    const group = groups.get(at);
    if (group !== undefined) group.plans.push(plan);
    else {
      const whole = isWhole(slot.cuts);
      groups.set(at, { fact: slot.fact, restrictions, plans: [plan], whole });
    }
  }
  const whole = [...slots.values()].flatMap(({ fact, cuts }) => (isWhole(cuts) ? [fact] : []));
  return { wants, groups: [...groups.values()], asked, slots, facts: whole, plans, restricted };
}

/** Whether the cut `at` of the question is, for that table, that of the date of its rows. */
function cutsTime({ prepared }: Engine, table: string, at: number): boolean {
  const { model, question } = prepared;
  const name = question.by[at]?.dimension ?? "";
  if (model.time?.dimension === name) return true;
  const dimension = Object.hasOwn(model.dimensions, name) ? model.dimensions[name] : undefined;
  if (dimension === undefined) return false;
  if (dimension.table === model.time?.calendar?.table) return true;
  return dimension.table === table && model.tables[table]?.date?.column === dimension.column;
}

// ── Joining ─────────────────────────────────────────────────────────────────────────────

interface OutputColumn {
  readonly column: DataModelAnswerColumn;
  readonly measure: string;
  /** Of which figure it is (`wantKey`), or from which two columns it comes. */
  readonly from: string | { readonly value: number; readonly comparison: number };
  /** The currency its figures are looked for with, when the measure comes out separated. */
  readonly currency: string | null;
  /** What holds where there was no row. */
  readonly absent: CommonValue;
}

/**
 * The columns of a measure. What each one says comes out only with the figure: if not, it would give away a
 * column that is not seen. `other`: the same figure in the other period, which may bring currencies this one
 * does not.
 */
function measureColumns(
  prepared: Prepared,
  name: string,
  asked: Asked | undefined,
  other: Asked | undefined,
  results: ReadonlyMap<string, MeasureResult>,
): OutputColumn[] {
  const { model, question, input } = prepared;
  const measure = model.measures[name];
  const divided = measureDivides(
    model,
    name,
    (table, column) => prepared.tables.get(table)?.dividing.has(column) === true,
  );
  const column = (
    type: CommonType,
    absent: CommonValue,
    unit: string | null,
    currency: string | null,
    shown: string | null,
    apart: string | null = null,
  ): OutputColumn => ({
    measure: name,
    from: wantKey({ name, moved: false }),
    currency,
    absent,
    column: {
      name,
      role: "measure",
      type,
      ...(asked?.kind === "aggregate" ? ownLabel(prepared, name) : {}),
      // An amount is known to be one by its currency, also when the model did not say its format.
      ...(shown === null ? shape : { ...shape, format: "currency" as const }),
      ...(shown === null ? {} : { currency: shown }),
      ...(apart === null ? {} : { splitCurrency: apart }),
      ...(unit === null ? {} : { unit }),
      ...(divided ? { divided } : {}),
    },
  });
  const declared = measure?.format;
  // The shape the column gives comes out only with a plan: without it, it may be of one that is not
  // seen.
  const shape: ColumnShape =
    asked?.kind === "aggregate"
      ? asked.plan.shown
      : {
          ...(declared === undefined ? {} : { format: declared.kind }),
          ...(declared?.decimals === undefined ? {} : { decimals: declared.decimals }),
        };
  const slotsOf = (one: Asked | undefined) =>
    one?.kind === "formula" ? one.slots : one?.kind === "aggregate" ? [one.slot] : [];
  const codesIn = (one: Asked | undefined) => {
    const rows = slotsOf(one).flatMap((key) => results.get(key)?.rows ?? []);
    return new Set(rows.flatMap((row) => row.currency ?? []));
  };
  /** One column per currency, with those there were in either of the two periods. */
  const byCurrency = (build: (code: string) => OutputColumn): OutputColumn[] =>
    [...new Set([...codesIn(asked), ...codesIn(other)])].sort().map(build);
  if (asked?.kind === "formula") {
    const { type, unit, currency, split, money } = asked.result;
    const found = split
      ? byCurrency((code) =>
          money ? column(type, null, unit, code, code) : column(type, null, unit, code, null, code),
        )
      : [];
    if (found.length > 0) return found;
    return [column(type, null, unit, null, currency)];
  }

  const plan = asked?.kind === "aggregate" ? asked.plan : null;
  const result = asked?.kind === "aggregate" ? results.get(asked.slot) : undefined;
  const said = measure && !isFormulaMeasure(measure) ? measure.format : undefined;
  const format = plan === null ? said : plan.format;
  const unit = (format?.kind === "number" ? format.unit : undefined) ?? null;
  const type: CommonType = result?.type ?? "decimal";
  const absent = plan === null ? null : absentOf(plan);
  if (result?.split === true && asked?.kind === "aggregate") {
    const found = byCurrency((code) => column(type, absent, unit, code, code));
    if (found.length > 0) return found;
  }
  if (format?.kind !== "currency") return [column(type, absent, unit, null, null)];
  const { currency } = format;
  const shown =
    question.currency ??
    (currency.kind === "fixed"
      ? currency.currency
      : currency.kind === "workspace"
        ? input.workspace.currency
        : null);
  return [column(type, absent, unit, null, shown)];
}

/** How a cut is written: what the column of the dataset it cuts by says. */
function dimensionShape(
  { model, tables }: Prepared,
  name: string,
): Pick<DataModelAnswerColumn, "format" | "decimals" | "currency" | "unit" | "divided"> {
  const dimension = Object.hasOwn(model.dimensions, name) ? model.dimensions[name] : undefined;
  if (dimension === undefined) return {};
  const table = tables.get(dimension.table);
  const column = table?.columns.get(dimension.column);
  if (column === undefined) return {};
  return {
    ...(table?.dividing.has(column.name) ? { divided: true as const } : {}),
    ...(column.format === null ? {} : { format: column.format }),
    ...(column.decimals === null ? {} : { decimals: column.decimals }),
    ...(column.currency === null ? {} : { currency: column.currency }),
    ...(column.unit === null ? {} : { unit: column.unit }),
  };
}

/**
 * What the dataset calls a column the question brings: the model has no name for it (ADR 0368). That
 * of one that is not seen is not told, as its format is not.
 */
function ownLabel({ question, tables, classOf }: Prepared, name: string): { label?: string } {
  const own = Object.hasOwn(question.columns, name) ? question.columns[name] : undefined;
  // How many rows there are and a formula are of no column, and what the person wrote goes first.
  if (own === undefined || own.kind === "rows" || own.kind === "formula") return {};
  if (own.label !== undefined) return {};
  if (classOf(own.table, own.column) !== "normal") return {};
  const label = tables.get(own.table)?.columns.get(own.column)?.label ?? null;
  return label === null ? {} : { label };
}

const NUMBERS: ReadonlySet<CommonType> = new Set(["integer", "decimal", "float"]);

/**
 * The columns of the question: each measure and, if compared, what it was worth before and how much
 * it changed.
 */
function outputColumns(
  prepared: Prepared,
  { wants, asked }: Planned,
  results: ReadonlyMap<string, MeasureResult>,
): OutputColumn[] {
  const columns: OutputColumn[] = [];
  for (const name of prepared.question.measures) {
    const key = wantKey({ name, moved: true });
    const compares = wants.some((want) => want.moved && want.name === name);
    const other = asked.get(key);
    const own = asked.get(wantKey({ name, moved: false }));
    for (const one of measureColumns(prepared, name, own, other, results)) {
      const value = columns.push(one) - 1;
      if (!compares) continue;
      const absent = other?.kind === "aggregate" ? absentOf(other.plan) : null;
      const comparison =
        columns.push({ ...one, from: key, absent, column: { ...one.column, part: "comparison" } }) -
        1;
      // The variation is a ratio: it does not inherit the unit or the shape of the figure.
      const { currency, splitCurrency, unit: _, format: _f, decimals: _d, ...said } = one.column;
      if (!NUMBERS.has(said.type)) continue;
      const from = { value, comparison };
      columns.push({
        ...one,
        from,
        absent: null,
        column: { ...one.column, part: "difference" },
      });
      // A ratio is not money: if the measure comes out by currency, it says of which the rows are.
      const apart = splitCurrency ?? (one.currency === null ? undefined : currency);
      columns.push({
        ...one,
        from,
        absent: null,
        column: {
          ...said,
          type: "float",
          part: "change",
          ...(apart === undefined ? {} : { splitCurrency: apart }),
        },
      });
    }
  }
  return columns;
}

/**
 * What a total holds where there was no row. In a snapshot it is not known whether it is zero: there may
 * be none.
 */
const absentOf = (plan: MeasurePlan): 0 | null =>
  COUNTS.has(plan.agg) && plan.overTime === undefined ? 0 : null;

interface Line {
  readonly by: readonly CommonValue[];
  readonly cells: Map<number, CommonValue>;
  /** The columns where the calculation between totals lacked a part. */
  readonly missing: Set<number>;
}
const newLine = (by: readonly CommonValue[]): Line => ({
  by,
  cells: new Map(),
  missing: new Set(),
});

const lineKey = (types: readonly CommonType[], by: readonly CommonValue[]) =>
  JSON.stringify(by.map((value, i) => valueKey(types[i] ?? "text", value)));

/** The lines of the response: that of each total with all the cuts. */
function openLines(
  lines: Map<string, Line>,
  types: readonly CommonType[],
  results: Iterable<MeasureResult>,
): void {
  for (const { rows, split } of results) {
    for (const { by, currency } of rows) {
      if (split && currency === null) continue;
      const key = lineKey(types, by);
      if (!lines.has(key)) lines.set(key, newLine(by));
    }
  }
}

/** The value of each total in a group, by its line and its currency. */
type Totals = ReadonlyMap<string, MeasureRow>;
const totalKey = (line: string, currency: string | null) => `${currency ?? ""}${line}`;
function indexed(result: MeasureResult, types: readonly CommonType[]): Totals {
  return new Map(result.rows.map((row) => [totalKey(lineKey(types, row.by), row.currency), row]));
}

/**
 * The calculation of a column with a running total, by its position: it continues from one batch of rows
 * to the next.
 */
type Sums = Map<number, ReturnType<FormulaResult["start"]>>;

/**
 * Whether a row has nothing to be compared with: 29 February against a year without it. There counting does
 * not give zero, because there is nowhere to count.
 */
function withoutPair(engine: Engine, { fact }: Slot): (by: readonly CommonValue[]) => boolean {
  const { compared } = fact;
  if (compared === null) return () => false;
  if (compared.fetch === null) return () => true;
  const rules = engine.prepared.model.time ?? null;
  const labels = fact.cuts.map(({ ofTime, target }) =>
    // The values of an own calendar are not known without reading it.
    ofTime && target !== null && target.kind !== "calendar"
      ? comparedLabels(compared, levelOf(target), rules)
      : null,
  );
  return (by) =>
    labels.some((known, i) => known !== null && by.length > 0 && !known.has(String(by[i])));
}

/**
 * Puts the figures in their lines. `rest`: it is the rest row, where each total already arrived without
 * cuts. `sums`: only the measures with a running total, and the lines already come in the order of the
 * response; without it, the others.
 */
function fill(
  engine: Engine,
  planned: Planned,
  columns: readonly OutputColumn[],
  lines: Iterable<Line>,
  types: readonly CommonType[],
  results: ReadonlyMap<string, MeasureResult>,
  rest: boolean,
  sums: Sums | null = null,
): void {
  const indexes = new Map<string, { readonly totals: Totals; readonly split: boolean }>();
  const kept = (cuts: readonly number[]) => (rest ? [] : cuts);
  const indexOf = (key: string, cuts: readonly number[]) => {
    const known = indexes.get(key);
    if (known !== undefined) return known;
    const result = results.get(key);
    if (result === undefined) return null;
    const totals = indexed(
      result,
      kept(cuts).map((at) => types[at] ?? "text"),
    );
    const made = { totals, split: result.split };
    indexes.set(key, made);
    return made;
  };
  const all = types.map((_, at) => at);
  const alone = new Map<string, (by: readonly CommonValue[]) => boolean>();
  /** Whether the total `key` has no other period to look at in that line. */
  const unpaired = (key: string, cuts: readonly number[], line: Line): boolean => {
    let known = alone.get(key);
    if (known === undefined) {
      const slot = planned.slots.get(key);
      known = slot === undefined ? () => false : withoutPair(engine, slot);
      alone.set(key, known);
    }
    return known(kept(cuts).map((at) => line.by[at] ?? null));
  };
  const readers = columns.map(({ from, currency }, column) => {
    const asked = typeof from === "string" ? planned.asked.get(from) : undefined;
    const ordered = asked?.kind === "formula" && asked.result.ordered;
    if (ordered !== (sums !== null)) return () => undefined;
    /** A total in line `line`. */
    const find = (key: string, cuts: readonly number[], line: Line): MeasureRow | undefined => {
      const index = indexOf(key, cuts);
      if (index === null) return undefined;
      const at = kept(cuts);
      const by = lineKey(
        at.map((one) => types[one] ?? "text"),
        at.map((one) => line.by[one] ?? null),
      );
      return index.totals.get(totalKey(by, index.split ? currency : null));
    };
    if (asked?.kind === "aggregate") {
      return (line: Line) =>
        find(asked.slot, all, line) ??
        (unpaired(asked.slot, all, line) ? { value: null } : undefined);
    }
    if (asked?.kind !== "formula") return () => undefined;
    const { result, whole } = asked;
    const moved = columns[column]?.column.part === "comparison";
    const next = sums?.get(column) ?? result.start();
    sums?.set(column, next);
    return (line: Line) => {
      // In a line without rows (another measure opened it, or the other period) the calculation lacks
      // nothing. Separated by currency, there is no calculation to do either. A running one does continue:
      // there what it carried holds.
      const outside = !whole.some((key) => find(key, all, line) !== undefined);
      if (outside && result.split && !ordered) return { value: null, missing: false };
      const read: FormulaSummaryReader = (grouping, summary) => {
        const asIs = result.totalAt(grouping, summary);
        const total = moved ? { ...asIs, compared: true } : asIs;
        const key = slotKey(total);
        const plan = planned.plans.get(key);
        const found = find(key, total.cuts, line);
        if (found !== undefined || plan === undefined) return found?.total ?? null;
        const none = absentOf(plan) !== 0 || unpaired(key, total.cuts, line);
        return none ? null : { n: 0n, d: 1n, scale: 0 };
      };
      const { value, missing } = next(read);
      return { value: writeValue(value, result.type), missing: missing && !outside };
    };
  });
  for (const line of lines) {
    readers.forEach((read, at) => {
      const found = read(line);
      if (found === undefined) return;
      line.cells.set(at, found.value);
      if ("missing" in found && found.missing) line.missing.add(at);
    });
  }
}

/** What a line holds in a column, also how much it changed, which comes from two others. */
function cellOf(columns: readonly OutputColumn[], line: Line, at: number): CommonValue {
  const column = columns[at];
  if (column === undefined || line.cells.has(at)) return line.cells.get(at) ?? null;
  const { from, absent } = column;
  if (typeof from === "string") return absent;
  const side = (one: number) => ({
    type: columns[one]?.column.type ?? "decimal",
    value: cellOf(columns, line, one),
  });
  const { delta, ratio } = compareValues(side(from.value), side(from.comparison)).variation;
  return column.column.part === "change" ? ratio : delta;
}

/** One of the things the lines go by. */
interface SortKey {
  readonly type: CommonType;
  readonly direction: 1 | -1;
  readonly of: (line: Line) => CommonValue;
}

/** What a cut goes by: what the model says of it and, where that says nothing or ties, its own values. */
function cutKeys(
  cut: number,
  type: CommonType,
  order: CutOrder | undefined,
  direction: 1 | -1,
): readonly SortKey[] {
  const own: SortKey = { type, direction, of: (line) => line.by[cut] ?? null };
  return order === undefined
    ? [own]
    : [{ type: order.type, direction, of: (line) => order.of(own.of(line)) }, own];
}

/** The lines by those keys, one after another. The empty one goes at the end. */
function sortedBy(
  lines: readonly Line[],
  keys: readonly SortKey[],
  collator: Intl.Collator,
): Line[] {
  const comparisons = keys.map(({ type, direction, of }) => {
    const ordering = orderingOf(type, collator);
    return (a: Line, b: Line): number => {
      const x = of(a);
      const y = of(b);
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      if (ordering === null) {
        const left = valueKey(type, x) ?? "";
        const right = valueKey(type, y) ?? "";
        return (left < right ? -1 : left > right ? 1 : 0) * direction;
      }
      return ordering.compare(ordering.prepare(x), ordering.prepare(y)) * direction;
    };
  });
  return [...lines].sort((a, b) => {
    for (const compare of comparisons) {
      const found = compare(a, b);
      if (found !== 0) return found;
    }
    return 0;
  });
}

/** Orders as the question asks; ties, and without an order, by the cuts. */
function sorted(
  prepared: Prepared,
  lines: readonly Line[],
  types: readonly CommonType[],
  columns: readonly OutputColumn[],
  orders: ReadonlyMap<number, CutOrder>,
): Line[] {
  const keys: SortKey[] = [];
  const names = prepared.question.by.map((one) => one.dimension);
  for (const { field, direction, part } of prepared.question.sort) {
    const turn = direction === "asc" ? 1 : -1;
    const cut = names.indexOf(field);
    if (cut >= 0) {
      keys.push(...cutKeys(cut, types[cut] ?? "text", orders.get(cut), turn));
      continue;
    }
    const ofPart = (wanted: ComparedPart | undefined) =>
      columns.flatMap((one, at) =>
        one.measure === field && one.column.part === wanted ? [{ one, at }] : [],
      );
    const changed = part === undefined ? [] : ofPart(part);
    // Without comparing there is nothing of that: the figure rules.
    const matching = changed.length > 0 ? changed : ofPart(undefined);
    // A currency without any figure (there was only in the other period) has nothing to order.
    const filled = matching.filter(({ at }) =>
      lines.some((line) => cellOf(columns, line, at) !== null),
    );
    const [first, second] = filled;
    // Figures in different currencies are not ordered among themselves.
    if (second !== undefined) throw modelError("mixed_units", { name: field });
    if (first === undefined) continue;
    keys.push({
      type: first.one.column.type,
      direction: turn,
      of: (line) => cellOf(columns, line, first.at),
    });
  }
  types.forEach((type, cut) => {
    keys.push(...cutKeys(cut, type, orders.get(cut), 1));
  });
  return sortedBy(lines, keys, new Intl.Collator(prepared.input.workspace.locale));
}

/** The values of a cut that goes by another column, in that order and each once, of those lines. */
function valuesInOrder(
  cut: number,
  type: CommonType,
  order: CutOrder,
  lines: readonly Line[],
  collator: Intl.Collator,
): NonNullable<DataModelAnswerColumn["ordered"]> {
  const found = new Map<string | null, Line>();
  for (const line of lines) {
    const key = valueKey(type, line.by[cut] ?? null);
    if (!found.has(key)) found.set(key, line);
  }
  return sortedBy([...found.values()], cutKeys(cut, type, order, 1), collator).flatMap((line) => {
    const value = line.by[cut] ?? null;
    return typeof value === "object" && value !== null ? [] : [value];
  });
}

/** The tables a group of measures reads: its own and those it reaches through its relationships. */
function* tablesOf({ model }: Prepared, { fact, plans, restrictions }: Group): Iterable<string> {
  yield fact.table.name;
  const paths = [...usedPaths(fact, plans), ...restrictions.paths.map((one) => one.path)];
  for (const path of paths) for (const step of path) yield step.to;
  const calendar = model.time?.calendar?.table;
  const byCalendar = [...fact.cuts, ...fact.conditions].some(
    ({ target }) => target?.kind === "calendar",
  );
  if (calendar !== undefined && (byCalendar || restrictions.calendar.length > 0)) yield calendar;
  if (model.rates !== undefined && plans.some((one) => one.converts)) yield model.rates.table;
}

async function answer(input: ModelEngineInput, moments: ReadonlySet<string>): Promise<SetAnswer> {
  let engine = await Engine.open(prepare(input, moments));
  const { prepared } = engine;
  await engine.readSets(() =>
    readSets(engine, (question) => answer({ ...prepared.input, question }, moments)),
  );
  for (;;) {
    try {
      return await answerIn(engine);
    } catch (error) {
      // Each round has fewer places than the previous one: it ends.
      if (!(error instanceof OtherPlace)) throw error;
      engine = engine.within(error.locations);
    }
  }
}

/**
 * Up to which day each table can be compared in a period in progress. Two days of this month with a
 * single one loaded, against two of the month before, would be a fall that nobody had: what arrives at night
 * is always one day short. A table with nothing in the period has no such day, and is left as it is.
 */
async function reachOf(
  engine: Engine,
  { until, current }: ComparedPeriod,
  groups: readonly Group[],
): Promise<Reach> {
  const late = new Set<string>();
  const short = new Map<string, ComparedPeriod>();
  await atOnce(
    groups.map(({ fact: { table, date, compared } }) => async () => {
      if (compared === null || date === null) return;
      const range = await engine.dateRange(table.name, date.column, date.kind);
      if (range === null) return;
      const [, last] = range;
      if (last > until && until < current.to) late.add(table.name);
      // The date of a week or of a month is its first day: it does not say up to which one it goes.
      const daily = date.grain === "day" || date.grain === "hour";
      if (!daily || last >= until || last < current.from || short.has(table.name)) return;
      const stopped = await engine.once(`stops:${last}`, () =>
        comparedPeriod(engine.prepared, last),
      );
      if (stopped !== null) short.set(table.name, stopped);
    }),
  );
  return { late, short };
}

/** Of the periods those tables are compared with, the one that goes the furthest. */
const furthest = (facts: readonly FactPlan[]): ComparedPeriod | null =>
  facts.reduce<ComparedPeriod | null>(
    (most, { compared }) =>
      compared !== null && (most === null || compared.until > most.until) ? compared : most,
    null,
  );

/** Answers in a single place: the first its tables prefer, of those that have them all. */
async function answerIn(engine: Engine): Promise<SetAnswer> {
  const { prepared } = engine;
  const { question } = prepared;
  let planned = plan(engine);
  const expect = () => {
    for (const group of planned.groups) engine.expect(tablesOf(prepared, group));
  };
  let { period } = engine;
  if (period?.samePoint) {
    expect();
    const reach = await reachOf(engine, period, planned.groups);
    if (reach.late.size + reach.short.size > 0) planned = plan(engine, reach);
    period = furthest(planned.facts.filter(({ table }) => !reach.late.has(table.name))) ?? period;
  }
  const { wants, groups, asked, facts, restricted } = planned;

  // With a single measure, that it cannot be given is an error; with several, it goes empty and a
  // warning is given.
  const [only, ...more] = question.measures;
  const alone = only === undefined ? undefined : asked.get(wantKey({ name: only, moved: false }));
  if (more.length === 0 && only !== undefined && alone?.kind === "unavailable") {
    const { reason, name, grain } = alone.unavailable;
    throw modelError(reason, {
      measure: only,
      ...(name === null ? {} : { name }),
      ...(grain === undefined ? {} : { grain }),
    });
  }

  expect();

  const results = new Map<string, MeasureResult>();
  /**
   * Those that come out with all the cuts of the question: they say which rows the response has.
   */
  const whole: MeasureResult[] = [];
  const orders = new Map<number, CutOrder>();
  const ran = await atOnce([
    ...groups.map((group) => async () => ({ group, found: await runGroup(engine, group) })),
    ...cutOrders(engine).map((read) => async () => {
      const known = await read();
      if (known !== null) orders.set(...known);
      return null;
    }),
  ]);
  for (const one of ran) {
    if (one === null) continue;
    const { group, found } = one;
    for (const [key, result] of found) {
      results.set(key, result);
      if (group.whole) whole.push(result);
    }
  }

  const masked = question.by.map((_, i) =>
    facts.some((fact) => fact.cuts.length === question.by.length && fact.cuts[i]?.target === null),
  );
  const types = question.by.map((_, i): CommonType => whole[0]?.cuts[i] ?? "text");
  const columns = outputColumns(prepared, planned, results);
  const lines = new Map<string, Line>();
  openLines(lines, types, whole);
  // Without cuts there is always one row, if some measure could be calculated.
  if (question.by.length === 0 && lines.size === 0 && results.size > 0) {
    lines.set(lineKey(types, []), newLine([]));
  }
  fill(engine, planned, columns, lines.values(), types, results, false);
  let ordered = sorted(prepared, [...lines.values()], types, columns, orders);

  const notices: DataModelNotice[] = [];
  const sums: Sums = new Map();
  let restRow: number | null = null;
  /** The figures that cannot be given in the rest row. */
  const noRest = new Set<string>();
  const rowsBeforeLimit = ordered.length;
  const { limit } = question;
  if (limit !== null && ordered.length > limit.count) {
    const top = ordered.slice(0, limit.count);
    ordered = top;
    // A running total adds the rows as they were left: after ordering and cutting them (ADR 0160).
    fill(engine, planned, columns, top, types, results, false, sums);
    if (limit.rest && question.by.length > 0) {
      if (types.some((type) => type === "float" || type === "binary" || type === "json")) {
        throw questionError("rest_not_in_source");
      }
      const rest = new Map<string, MeasureResult>();
      const counted: Group[] = [];
      for (const group of groups) {
        // The rest row of a snapshot would add snapshots of different dates.
        const byTime = group.fact.cuts.some((cut) => cut.ofTime);
        if (byTime && group.fact.table.definition.kind === "snapshot") {
          const keys = new Set(group.plans.map((one) => one.name));
          for (const [want, one] of asked) {
            const used =
              one.kind === "aggregate" ? [one.slot] : one.kind === "formula" ? one.slots : [];
            if (used.some((key) => keys.has(key))) noRest.add(want);
          }
          continue;
        }
        counted.push(group);
      }
      const found = await atOnce(
        counted.map(
          (group) => () =>
            // A `TOTAL` does not leave out what was already counted: in this row, without any cut to keep,
            // it is that of everything.
            runGroup(engine, {
              ...group,
              ...(group.whole
                ? { rest: top.map((line) => line.by) }
                : { fact: { ...group.fact, cuts: [] } }),
            }).catch((error: unknown) => {
              // Without the groups in view the same question fit: those that do not fit in the source are
              // these.
              throw hasTooManyValues(error) ? questionError("rest_not_in_source") : error;
            }),
        ),
      );
      for (const [key, result] of found.flatMap((one) => [...one])) rest.set(key, result);
      const line = newLine(question.by.map(() => null));
      const shown = columns.map((column) =>
        typeof column.from === "string" && noRest.has(column.from)
          ? { ...column, from: "" }
          : column,
      );
      fill(engine, planned, shown, [line], types, rest, true);
      fill(engine, planned, shown, [line], types, rest, true, sums);
      for (const name of question.measures) {
        if (!noRest.has(wantKey({ name, moved: false }))) continue;
        notices.push({
          code: "measure_not_available",
          measure: name,
          reason: "not_additive_over_time",
          name: null,
        });
      }
      restRow = ordered.length;
      ordered = [...ordered, line];
    }
  } else fill(engine, planned, columns, ordered, types, results, false, sums);

  for (const want of wants) {
    const { name, moved } = want;
    const key = wantKey(want);
    const one = asked.get(key);
    const own = moved ? asked.get(wantKey({ name, moved: false })) : undefined;
    const ofPeriod = moved ? { compared: true as const } : {};
    // What cannot be given in any period is said once.
    if (one?.kind === "unavailable" && own?.kind !== "unavailable") {
      const { reason, name: at } = one.unavailable;
      const code = "measure_not_available";
      notices.push({ code, measure: name, reason, name: at, ...ofPeriod });
    }
    if (!moved && restricted.has(name)) notices.push({ code: "restricted", measure: name });
    if (one?.kind === "aggregate") {
      const own = results.get(one.slot)?.notices ?? [];
      notices.push(...own.map((notice) => ({ ...notice, measure: name })));
    }
    if (one?.kind === "formula") {
      const parts = one.slots.flatMap((key) => results.get(key)?.notices ?? []);
      notices.push(...formulaNotices(name, parts));
      const without = ordered.filter((line) =>
        columns.some((column, at) => column.from === key && line.missing.has(at)),
      );
      if (without.length > 0) {
        const count = without.length;
        notices.push({ code: "empty_operands", measure: name, of: "groups", count, ...ofPeriod });
      }
    }
  }

  const collator = new Intl.Collator(prepared.input.workspace.locale);
  const orderedValues = (cut: number): Pick<DataModelAnswerColumn, "ordered"> => {
    const order = orders.get(cut);
    if (order === undefined) return {};
    const own = ordered.filter((_, row) => row !== restRow);
    return { ordered: valuesInOrder(cut, types[cut] ?? "text", order, own, collator) };
  };
  const cuts = question.by.map(
    ({ dimension, level }, i): DataModelAnswerColumn => ({
      name: dimension,
      role: "dimension",
      type: types[i] ?? "text",
      ...ownLabel(prepared, dimension),
      ...(level === undefined ? {} : { level }),
      ...(masked[i] === true ? { masked: true as const } : {}),
      // A date cut by a level is no longer the column.
      ...(level === undefined && masked[i] !== true ? dimensionShape(prepared, dimension) : {}),
      ...(masked[i] === true ? {} : orderedValues(i)),
    }),
  );
  const valueAt = (line: Line, row: number, at: number): CommonValue => {
    // A measure that was not calculated goes empty, also where counting would give zero.
    const shown =
      row !== restRow
        ? columns
        : columns.map((one) =>
            typeof one.from === "string" && noRest.has(one.from) ? { ...one, absent: null } : one,
          );
    return cellOf(shown, line, at);
  };
  const { told } = engine.sets;
  const hidden =
    masked.includes(true) || [...asked.values()].some((one) => one.kind === "restricted");
  const answered: DataModelAnswer = {
    columns: [...cuts, ...columns.map((one) => one.column)],
    rows: ordered.map((line, row) => [
      ...line.by,
      ...columns.map((_, at) => valueAt(line, row, at)),
    ]),
    restRow,
    rowsBeforeLimit,
    comparison: period && {
      against: period.against,
      ...(period.shift === undefined ? {} : { shift: period.shift }),
      current: period.current,
      compared: period.fetch,
      inProgress: period.inProgress,
      ...(period.samePoint === undefined ? {} : { samePoint: period.samePoint }),
      unpaired: period.unpaired,
    },
    ...(prepared.before === null ? {} : { before: prepared.before }),
    ...(told.length === 0 ? {} : { sets: told }),
    notices,
  };
  return { answer: answered, hidden };
}

type MeasureNotice = Extract<DataModelNotice, { readonly measure: string }>;

/**
 * The warnings of the totals of a formula, said of it and once each. Two totals of the same table warn
 * about the same rows: the one that counts more stays. What a total left out in money is not what the
 * formula lacks: it goes without an amount.
 */
function formulaNotices(name: string, parts: readonly DataModelNotice[]): DataModelNotice[] {
  const found = new Map<string, { readonly size: number; readonly notice: MeasureNotice }>();
  for (const part of parts) {
    if (!("measure" in part)) continue;
    const notice: MeasureNotice = {
      ...part,
      measure: name,
      ...("amount" in part ? { amount: null } : {}),
    } as MeasureNotice;
    const { rows, keys, count, ...rest } = notice as MeasureNotice & {
      rows?: number;
      keys?: number;
      count?: number;
    };
    const size = rows ?? keys ?? count ?? 0;
    const key = JSON.stringify(rest);
    if (size > (found.get(key)?.size ?? -1)) found.set(key, { size, notice });
  }
  return [...found.values()].map(({ notice }) => notice);
}

/**
 * A date the question brings and the model does not declare is read as the clock of the business until
 * its values say they are moments (ADR 0368): then it is noted, and the question starts again.
 */
function learnMoment(input: ModelEngineInput, error: unknown, moments: Set<string>): boolean {
  if (!isAppError(error) || error.details.reason !== "date_type_mismatch") return false;
  const { table, column } = error.details;
  if (typeof table !== "string" || typeof column !== "string") return false;
  const read = validateDataModelQuestion(input.question, input.model);
  const key = ownDateKey({ table, column });
  if (!read.ok || moments.has(key)) return false;
  if (!readsOwnDate(input.model, read.question.columns, { table, column })) return false;
  moments.add(key);
  return true;
}

/** Answers a question to a model. The errors are `AppError` with a stable `details.reason`. */
export async function answerModelQuestion(input: ModelEngineInput): Promise<DataModelAnswer> {
  const moments = new Set<string>();
  for (let attempt = 0; attempt < 2; ) {
    try {
      return (await answer(input, moments)).answer;
    } catch (error) {
      if (learnMoment(input, error, moments)) continue;
      // The data changed while being calculated: it is calculated again, whole.
      if (!(error instanceof StaleRange)) throw error;
      attempt += 1;
    }
  }
  throw new AppError("conflict", "The data changed while the question was being answered", {
    details: { reason: "data_changed" },
  });
}
