/**
 * A measure by formula facing a question (ADR 0228, point 7, and ADR 0251): which totals it needs, in which
 * cuts, and the calculation between them.
 *
 * A total is what the source summarizes: a measure of the model that gathers a column, or a summary written
 * in the formula (`SUM(...)`). Each one is asked for as one more measure of its table, with the usual rules
 * (paths, permissions, snapshots, currency); what goes between totals is calculated here, exactly,
 * afterwards.
 */
import type { CommonType } from "@mixto/connectors";
import {
  type DataModelErrorCode,
  formulaSummaryTable,
  isFormulaMeasure,
  withOwnUnit,
} from "@mixto/core/data-model";
import {
  checkFormula,
  emptyOperands,
  expandFormula,
  FORMULA_FUNCTIONS,
  type FormulaCallNode,
  type FormulaColumnNode,
  type FormulaKind,
  type FormulaMagnitude,
  type FormulaMeasureNode,
  type FormulaNode,
  type FormulaSummaryReader,
  isCut,
  planFormulas,
  printFormula,
  shownMagnitude,
  simpleMagnitude,
} from "@mixto/core/formula";
import { type FormulaCell, startFormulaCells } from "../formula-cells";
import type { Engine } from "./engine-context";
import { modelError } from "./errors";
import {
  factDate,
  type MeasurePlan,
  type ModelCurrency,
  type ModelSummary,
  summedMagnitude,
  type Unavailable,
} from "./fact";
import { outputType } from "./fact-query";
import { joinSets } from "./sets";
import { spotKey } from "./source";

/** What the source summarizes for a formula. */
export type Leaf = (
  | { readonly kind: "measure"; readonly table: string; readonly name: string }
  | { readonly kind: "summary"; readonly table: string; readonly summary: ModelSummary }
) & {
  /** The sets it looks at only, of the measures it goes in through. */
  readonly sets: readonly string[];
};

/** A total the formula asks for: which one and by which cuts of the question. */
export interface NeededTotal {
  readonly leaf: string;
  readonly cuts: readonly number[];
  /** In the period the question is compared with. */
  readonly compared: boolean;
  /**
   * It is not money, but comes out separated by this currency because the formula joins it with an
   * amount that is.
   */
  readonly apart?: ModelCurrency;
}

/** A formula ready to ask for its totals. */
export interface FormulaRequest {
  readonly name: string;
  /** How its definition is named among those that go in. */
  readonly tag: string;
  /** The whole formula, with one measure per total. */
  readonly formula: FormulaNode;
  readonly leaves: ReadonlyMap<string, Leaf>;
  readonly totals: readonly NeededTotal[];
  /** The totals added from one row to the next (`RUNNING`). */
  readonly accumulated: ReadonlySet<string>;
  /** The formula of each measure by formula that goes in, unexpanded. */
  readonly definitions: ReadonlyMap<string, FormulaNode>;
  /** Of which measure each one is. */
  readonly owners: ReadonlyMap<string, string>;
}

export type FormulaRead =
  | { readonly kind: "ok"; readonly request: FormulaRequest }
  | { readonly kind: "unavailable"; readonly unavailable: Unavailable };

const unavailable = (reason: DataModelErrorCode, name: string | null = null) =>
  ({ kind: "unavailable", unavailable: { reason, name } }) as const;

// A name of the model never has quotes: these do not clash with any, or among themselves.
// The same measure inside a set is another total.
const formulaTag = (name: string, sets: readonly string[]) =>
  JSON.stringify(["formula", name, ...sets]);
export const measureTag = (name: string, sets: readonly string[] = []) =>
  JSON.stringify(["measure", name, ...sets]);
const named = (name: string): FormulaMeasureNode => ({ kind: "measure", name });

/** The cuts of the question, as a formula names them. */
export const questionCuts = (engine: Engine): FormulaColumnNode[] =>
  engine.prepared.question.by.map(({ dimension }) => ({ kind: "column", name: dimension }));

export function readFormula(engine: Engine, name: string): FormulaRead {
  const { prepared } = engine;
  const { model } = prepared;
  if (prepared.brokenMeasures.has(name)) return unavailable("unknown_name");
  const leaves = new Map<string, Leaf>();
  const definitions = new Map<string, FormulaNode>();
  const owners = new Map<string, string>();
  /** In which sets each measure by formula goes in. */
  const inside = new Map<string, readonly string[]>();
  let unreachable = false;
  const calendar = model.time?.calendar?.table;
  // The calendar is reached through the date of the table.
  const reaches = (from: string, to: string) =>
    from === to ||
    (to === calendar && factDate(engine, from) !== null) ||
    prepared.route(from, to).kind !== "none";

  /** A measure by formula, with the sets of the ones that use it and its own. */
  const enter = (owner: string, outer: readonly string[]): FormulaMeasureNode => {
    const sets = joinSets(outer, model.measures[owner]?.sets);
    const tag = formulaTag(owner, sets);
    owners.set(tag, owner);
    inside.set(tag, sets);
    return named(tag);
  };

  /** Each summary and each measure, by the name of its total. */
  const define = (own: string, owner: string): FormulaNode => {
    const known = definitions.get(own);
    if (known !== undefined) return known;
    const sets = inside.get(own) ?? [];
    const measure = model.measures[owner];
    const kinds = prepared.formulas.get(owner);
    if (measure === undefined || !isFormulaMeasure(measure) || kinds === undefined) {
      throw modelError("unknown_name", { name: owner });
    }
    const replace = (node: FormulaNode): FormulaNode => {
      if (node.kind === "measure") {
        const used = model.measures[node.name];
        if (used === undefined) throw modelError("unknown_name", { name: node.name });
        if (isFormulaMeasure(used)) return enter(node.name, sets);
        const all = joinSets(sets, used.sets);
        const tag = measureTag(node.name, all);
        leaves.set(tag, { kind: "measure", table: used.table, name: node.name, sets: all });
        return named(tag);
      }
      if (node.kind !== "call") return node;
      const fn = FORMULA_FUNCTIONS.get(node.fn);
      if (fn?.use === "summary") return summary(node);
      const args = node.args.map((arg, i) => (fn && isCut(fn, i) ? arg : replace(arg)));
      return { ...node, args };
    };
    const summary = (node: FormulaCallNode): FormulaNode => {
      const table = formulaSummaryTable(node, reaches);
      if (table === null) {
        unreachable = true;
        return node;
      }
      const photo = model.tables[table]?.kind === "snapshot";
      const overTime = photo ? measure.overTime : undefined;
      const { currency } = measure.value;
      // The same summary in two measures is the same total only if they say the same of it.
      const tag = JSON.stringify([
        "summary",
        printFormula(node),
        overTime ?? null,
        currency ?? null,
        ...sets,
      ]);
      const made = { node, kinds, currency, overTime };
      leaves.set(tag, { kind: "summary", table, summary: made, sets });
      return named(tag);
    };
    const written = replace(measure.value.formula);
    definitions.set(own, written);
    return written;
  };

  const whole = enter(name, []);
  const expanded = expandFormula(whole, (node) => {
    if (node.kind !== "measure" || leaves.has(node.name)) return null;
    const owner = owners.get(node.name);
    if (owner === undefined) return null;
    return { key: node.name, name: owner, formula: define(node.name, owner) };
  });
  if (unreachable) return unavailable("grain_not_available");
  if (!expanded.ok) return unavailable("formula_too_large");

  const { formula } = expanded;
  const planned = planFormulas([formula], questionCuts(engine));
  if (!planned.ok) return unavailable("formula_too_large");
  const totals = planned.plan.groupings.flatMap(({ cuts, compared, measures }) =>
    measures.map((one): NeededTotal => ({ leaf: one.name, cuts, compared })),
  );
  if (engine.period === null && totals.some(({ compared }) => compared)) {
    return unavailable("comparison_required");
  }
  const accumulated = new Set<string>();
  const collect = (node: FormulaNode, inside: boolean): void => {
    if (node.kind === "measure" && inside) accumulated.add(node.name);
    if (node.kind !== "call") return;
    for (const arg of node.args) collect(arg, inside || node.fn === "running");
  };
  collect(formula, false);
  return {
    kind: "ok",
    request: { name, tag: whole.name, formula, leaves, totals, accumulated, definitions, owners },
  };
}

/** Where the currency of a total comes from, to know whether two are in the same. */
function currencyName({ currency }: MeasurePlan): string {
  if (currency === null) return "";
  if (currency.kind === "fixed") return currency.currency;
  return JSON.stringify([currency.columns.map(spotKey), currency.fallback]);
}

/** Whether a total is an amount, or is divided by one. */
function isMoney(leaf: Leaf, { format }: MeasurePlan): boolean {
  if (leaf.kind === "measure") return format?.kind === "currency";
  const magnitude = summedMagnitude(leaf.summary);
  return [magnitude?.of, magnitude?.per].some((one) => one?.kind === "currency");
}

/**
 * How the totals of a formula come out when no one asked for a currency. `by`: separated by that of each row,
 * and then all, also those that are not money (`apart`): if not, an amount in one currency would be divided
 * by the count of the rows of all. `mixed`: there are amounts of more than one part, and there is no column
 * where to put the result.
 */
export type Separation =
  | { readonly kind: "none" }
  | { readonly kind: "mixed" }
  | {
      readonly kind: "by";
      readonly currency: ModelCurrency;
      readonly apart: ReadonlySet<string>;
    };

export function separationOf(
  { leaves }: FormulaRequest,
  plans: ReadonlyMap<string, MeasurePlan>,
): Separation {
  const money: MeasurePlan[] = [];
  const apart = new Set<string>();
  for (const [tag, leaf] of leaves) {
    const plan = plans.get(tag);
    if (plan === undefined) continue;
    if (isMoney(leaf, plan)) money.push(plan);
    else apart.add(tag);
  }
  for (const { currency, converts } of money) {
    if (currency?.kind !== "columns" || converts) continue;
    if (new Set(money.map(currencyName)).size > 1) return { kind: "mixed" };
    const columns = currency.columns.map(({ table, column }) => ({ table, column }));
    const { fallback } = currency;
    return {
      kind: "by",
      currency: { kind: "column", columns, ...(fallback === null ? {} : { fallback }) },
      apart,
    };
  }
  return { kind: "none" };
}

/** The total that is really asked for. */
export const separated = (total: NeededTotal, separation: Separation): NeededTotal =>
  separation.kind === "by" && separation.apart.has(total.leaf)
    ? { ...total, apart: separation.currency }
    : total;

export interface FormulaResult {
  readonly type: CommonType;
  /**
   * In which currency it is left, if it is an amount and does not come out separated by currency.
   */
  readonly currency: string | null;
  readonly unit: string | null;
  /**
   * Without a requested currency, the amounts come out separated by that of each row, and the
   * formula too.
   */
  readonly split: boolean;
  /** Whether the result is an amount. */
  readonly money: boolean;
  /** Whether it has a running total: it has to be given the rows of the response in order. */
  readonly ordered: boolean;
  /** Starts the calculation of a column of the response. The running ones start empty. */
  readonly start: () => (read: FormulaSummaryReader) => FormulaCell;
  /** Which total each position `value` asks for is. */
  readonly totalAt: (grouping: number, summary: number) => NeededTotal;
}

/**
 * The calculation between totals, when it is already known how each arrives. It is checked again with the
 * currency they really arrive in: two amounts in different currencies that no one asked to convert are not
 * joined. An amount that can be converted next to a written number was already rejected by the model check.
 */
export function finishFormula(
  engine: Engine,
  request: FormulaRequest,
  plans: ReadonlyMap<string, MeasurePlan>,
  separation: Separation,
): FormulaResult | Unavailable {
  const { prepared } = engine;
  const { model, question } = prepared;
  const { name, formula, leaves, definitions, owners } = request;
  const planOf = (tag: string): MeasurePlan => {
    const plan = plans.get(tag);
    if (plan === undefined) throw modelError("unknown_name", { name });
    return plan;
  };

  const moneyOf = (plan: MeasurePlan) =>
    ({ kind: "currency", name: question.currency ?? currencyName(plan) }) as const;
  const magnitudeOf = (tag: string): FormulaMagnitude | null => {
    const leaf = leaves.get(tag);
    const plan = planOf(tag);
    if (leaf?.kind === "summary") {
      const own = summedMagnitude(leaf.summary);
      if (own?.of?.kind !== "currency" && own?.per?.kind !== "currency") return own;
      const money = moneyOf(plan);
      return {
        of: own.of?.kind === "currency" ? money : own.of,
        per: own.per?.kind === "currency" ? money : own.per,
      };
    }
    const { format } = plan;
    if (format?.kind === "currency") return simpleMagnitude(moneyOf(plan));
    if (format?.kind !== "number" || format.unit === undefined) return null;
    return simpleMagnitude({ kind: "unit", name: format.unit });
  };

  const scope = {
    // Only a `TOTAL` cut gets here.
    column: () => ({ type: "text", magnitude: null }) as const,
    table: () => false,
    variable: () => null,
  };
  const known = new Map<string, FormulaKind | null>();
  /** Measure by measure, because each one may give its unit a name. */
  const kindOf = (tag: string, owner: string): FormulaKind | null => {
    const before = known.get(tag);
    if (before !== undefined) return before;
    const definition = definitions.get(tag);
    const measure = model.measures[owner];
    if (definition === undefined || measure === undefined || !isFormulaMeasure(measure)) {
      throw modelError("unknown_name", { name: owner });
    }
    const checked = checkFormula(definition, {
      ...scope,
      measure: (one) => {
        if (leaves.has(one)) {
          return { type: outputType(planOf(one)), level: "total", magnitude: magnitudeOf(one) };
        }
        const inner = owners.get(one);
        // A `TOTAL` cut: the reviewer asks whether there is also a measure with that name.
        if (inner === undefined) return null;
        const kind = kindOf(one, inner);
        const level = kind?.level === "total" ? "total" : "result";
        return kind && { type: kind.type, level, magnitude: kind.magnitude };
      },
    });
    const kind = checked.ok ? withOwnUnit(measure, checked) : null;
    known.set(tag, kind);
    return kind;
  };
  // The types and levels were already checked against the datasets: the only thing that can fail is the
  // currency.
  const kind = kindOf(request.tag, name);
  if (kind === null || separation.kind === "mixed") return { reason: "mixed_units", name: null };
  const split = separation.kind === "by";

  const kindsOf = (one: FormulaNode): ReadonlyMap<FormulaNode, FormulaKind> => {
    const checked = checkFormula(one, {
      ...scope,
      measure: (tag) =>
        leaves.has(tag) ? { type: outputType(planOf(tag)), level: "total", magnitude: null } : null,
    });
    if (!checked.ok) throw modelError("unknown_name", { name });
    return checked.kinds;
  };
  const cuts = questionCuts(engine);
  const planned = planFormulas([formula], cuts);
  if (!planned.ok) return { reason: "formula_too_large", name: null };
  const { plan } = planned;
  const { settings } = engine.formulaClock;
  const kinds = kindsOf(formula);
  const flag = emptyOperands(formula, (node) => kinds.get(node)?.level === "value");
  const flagKinds = flag === null ? null : kindsOf(flag);
  const start = () =>
    startFormulaCells({
      formula,
      flag,
      plan,
      cuts,
      kinds: new Map([...kinds, ...(flagKinds ?? [])]),
      settings,
    });
  const shown = shownMagnitude(kind.magnitude);
  return {
    type: kind.type,
    currency: shown?.kind === "currency" && !split && shown.name !== "" ? shown.name : null,
    unit: shown?.kind === "unit" ? shown.name : null,
    split,
    money: shown?.kind === "currency",
    ordered: request.accumulated.size > 0,
    start,
    totalAt: (grouping, summary) => {
      const place = plan.groupings[grouping];
      const leaf = place?.measures[summary]?.name;
      if (place === undefined || leaf === undefined) throw modelError("unknown_name", { name });
      return separated({ leaf, cuts: place.cuts, compared: place.compared }, separation);
    },
  };
}
