/**
 * El motor de un modelo de datos (ADR 0225, 0227 y 0237): recibe una pregunta y entrega columnas,
 * filas y avisos. Cada tabla de hechos se agrega sola en su fuente y aquí se juntan los resultados
 * por las columnas del corte, se ordenan y se cortan.
 */
import type { CommonType, CommonValue } from "@mixto/connectors";
import { AppError } from "@mixto/core";
import {
  type DataModelAnswer,
  type DataModelAnswerColumn,
  type DataModelNotice,
  isFormulaMeasure,
  usesComparison,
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
import { comparedLabels } from "./compared";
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
import { spotKey } from "./source";
import type { ModelEngineInput } from "./types";

/** Los totales de una tabla que se pueden calcular en las mismas sentencias. */
interface Group {
  readonly fact: FactPlan;
  readonly restrictions: Restrictions;
  readonly plans: MeasurePlan[];
  /** Con todos los cortes de la pregunta. Si no, es un `TOTAL`. */
  readonly whole: boolean;
}

const COUNTS: ReadonlySet<string> = new Set(["count", "count_distinct", "count_rows"]);

/** Un total y sus cortes: lo que se le pide a la fuente una sola vez, lo usen las medidas que lo usen. */
interface Slot {
  readonly fact: FactPlan;
  readonly cuts: readonly number[];
  readonly outcome: MeasureOutcome;
}

/** Qué totales van juntos: mismo período, mismos cortes, mismo momento de la foto y misma moneda. */
function signature(plan: MeasurePlan, { cuts, fact }: Slot): string {
  const { currency, converts } = plan;
  const source =
    currency?.kind === "columns"
      ? [currency.columns.map(spotKey), currency.fallback]
      : (currency?.currency ?? null);
  const moved = fact.compared !== null;
  return JSON.stringify([cuts, moved, plan.table, photoMode(plan), converts, source]);
}

const slotKey = ({ leaf, cuts, compared, apart }: NeededTotal) =>
  JSON.stringify([leaf, cuts, compared, apart ?? null]);

/** Una cifra que se entrega: la de una medida de la pregunta, o la misma en el otro período (`moved`). */
interface Want {
  readonly name: string;
  readonly moved: boolean;
}
const wantKey = ({ name, moved }: Want) => JSON.stringify([name, moved]);

/** Las cifras de la pregunta. Una medida que ya mira el otro período no se compara otra vez. */
function wantsOf({ period, prepared: { model, question } }: Engine): Want[] {
  return question.measures.flatMap((name) => [
    { name, moved: false },
    ...(period === null || usesComparison(model, name) ? [] : [{ name, moved: true }]),
  ]);
}

/** Una de esas cifras, ya resuelta. */
type Asked =
  | { readonly kind: "aggregate"; readonly slot: string; readonly plan: MeasurePlan }
  | {
      readonly kind: "formula";
      readonly slots: readonly string[];
      /** Los que van con todos los cortes de la pregunta. */
      readonly whole: readonly string[];
      readonly result: FormulaResult;
    }
  | { readonly kind: "unavailable"; readonly unavailable: Unavailable }
  | { readonly kind: "restricted" };

interface Planned {
  readonly wants: readonly Want[];
  readonly groups: readonly Group[];
  /** Por `wantKey`. */
  readonly asked: ReadonlyMap<string, Asked>;
  readonly slots: ReadonlyMap<string, Slot>;
  readonly facts: readonly FactPlan[];
  readonly plans: ReadonlyMap<string, MeasurePlan>;
  /** Las medidas que no traen todo lo que hay detrás. */
  readonly restricted: ReadonlySet<string>;
}

function plan(engine: Engine): Planned {
  const { prepared } = engine;
  const { model, question } = prepared;
  const all = question.by.map((_, at) => at);
  const isWhole = (cuts: readonly number[]) => cuts.length === all.length;
  const facts = new Map<string, FactPlan>();
  const factOf = (table: string, { cuts, compared }: NeededTotal) => {
    const key = JSON.stringify([table, cuts, compared]);
    const fact = facts.get(key) ?? planFact(engine, table, cuts, compared);
    facts.set(key, fact);
    return fact;
  };
  const slots = new Map<string, Slot>();
  const need = (total: NeededTotal, leaf: Leaf): MeasureOutcome => {
    const key = slotKey(total);
    const known = slots.get(key);
    if (known !== undefined) return known.outcome;
    const { cuts } = total;
    const fact = factOf(leaf.table, total);
    const planned =
      leaf.kind === "measure"
        ? planMeasure(engine, fact, leaf.name, key)
        : planSummary(engine, fact, leaf.summary, key);
    const outcome =
      total.apart === undefined ? planned : separate(engine, fact, planned, total.apart);
    slots.set(key, { fact, cuts, outcome });
    return outcome;
  };

  // ── Qué totales pide cada medida ──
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
      const total = { leaf: measureTag(name), cuts: all, compared: moved };
      need(total, { kind: "measure", table: measure.table, name });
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
    // Una fórmula que solo pide totales, o cifras del otro período, igual necesita saber qué filas tiene la
    // respuesta.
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
      // Quitarle a una foto su corte de tiempo sumaría las de varios días.
      if (outcome.kind !== "ok") continue;
      const { overTime, table } = outcome.plan;
      const dropped = all.filter((at) => !total.cuts.includes(at));
      // Y acumular fotos a lo largo de las fechas, también.
      const summed = request.accumulated.has(total.leaf) ? all : dropped;
      if (overTime !== undefined && summed.some((at) => cutsTime(engine, table, at))) {
        refused ??= { reason: "not_additive_over_time", name: null };
      }
    }
    // Separada por moneda, todos sus totales miran las mismas filas: también los que no son plata.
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

  // ── Qué filas le tocan a quien pide ──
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
    // Un `TOTAL` mira las mismas filas que la cifra que se divide por él: se exigen los caminos de todos.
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

  // ── Qué se entrega de cada medida ──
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
      outcomes.some(({ outcome }) => outcome.kind === "restricted");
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
  // Cada fórmula cabe; que quepan todas juntas se mira aquí.
  const together = planFormulas(formulas, questionCuts(engine));
  if (!together.ok) {
    throw modelError("formula_too_large", { what: together.what, maximum: together.maximum });
  }

  // Solo lo que usa una medida que se entrega.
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

/** Si el corte `at` de la pregunta es, para esa tabla, el de la fecha de sus filas. */
function cutsTime({ prepared }: Engine, table: string, at: number): boolean {
  const { model, question } = prepared;
  const name = question.by[at]?.dimension ?? "";
  if (model.time?.dimension === name) return true;
  const dimension = Object.hasOwn(model.dimensions, name) ? model.dimensions[name] : undefined;
  if (dimension === undefined) return false;
  if (dimension.table === model.time?.calendar?.table) return true;
  return dimension.table === table && model.tables[table]?.date?.column === dimension.column;
}

// ── Juntar ─────────────────────────────────────────────────────────────────────────────

interface OutputColumn {
  readonly column: DataModelAnswerColumn;
  readonly measure: string;
  /** De qué cifra es (`wantKey`), o de qué dos columnas sale. */
  readonly from: string | { readonly value: number; readonly comparison: number };
  /** La moneda con que se buscan sus cifras, cuando la medida sale separada. */
  readonly currency: string | null;
  /** Lo que vale donde no hubo ninguna fila. */
  readonly absent: CommonValue;
}

/**
 * Las columnas de una medida. Lo que dice cada una sale solo con la cifra: si no, delataría una columna que no
 * se ve. `other`: la misma cifra en el otro período, que puede traer monedas que esta no.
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
      // Un monto se sabe que lo es por su moneda, también cuando el modelo no dijo su formato.
      ...(shown === null ? shape : { ...shape, format: "currency" as const }),
      ...(shown === null ? {} : { currency: shown }),
      ...(apart === null ? {} : { splitCurrency: apart }),
      ...(unit === null ? {} : { unit }),
    },
  });
  const declared = measure?.format;
  // La forma que da la columna sale solo con un plan: sin él, puede ser de una que no se ve.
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
  /** Una columna por moneda, con las que hubo en cualquiera de los dos períodos. */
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

/** Cómo se escribe un corte: lo que dice la columna del dataset por la que corta. */
function dimensionShape(
  { model, tables }: Prepared,
  name: string,
): Pick<DataModelAnswerColumn, "format" | "decimals" | "currency" | "unit"> {
  const dimension = Object.hasOwn(model.dimensions, name) ? model.dimensions[name] : undefined;
  if (dimension === undefined) return {};
  const column = tables.get(dimension.table)?.columns.get(dimension.column);
  if (column === undefined) return {};
  return {
    ...(column.format === null ? {} : { format: column.format }),
    ...(column.decimals === null ? {} : { decimals: column.decimals }),
    ...(column.currency === null ? {} : { currency: column.currency }),
    ...(column.unit === null ? {} : { unit: column.unit }),
  };
}

const NUMBERS: ReadonlySet<CommonType> = new Set(["integer", "decimal", "float"]);

/** Las columnas de la pregunta: cada medida y, si se compara, lo que valía antes y cuánto cambió. */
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
      // La variación es una razón: no hereda la unidad ni la forma de la cifra.
      const { currency, splitCurrency, unit: _, format: _f, decimals: _d, ...said } = one.column;
      if (!NUMBERS.has(said.type)) continue;
      const from = { value, comparison };
      columns.push({
        ...one,
        from,
        absent: null,
        column: { ...one.column, part: "difference" },
      });
      // Una razón no es plata: si la medida sale por moneda, dice de cuál son las filas.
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

/** Lo que vale un total donde no hubo ninguna fila. En una foto no se sabe si es cero: puede no haber. */
const absentOf = (plan: MeasurePlan): 0 | null =>
  COUNTS.has(plan.agg) && plan.overTime === undefined ? 0 : null;

interface Line {
  readonly by: readonly CommonValue[];
  readonly cells: Map<number, CommonValue>;
  /** Las columnas donde a la cuenta entre totales le faltó una parte. */
  readonly missing: Set<number>;
}
const newLine = (by: readonly CommonValue[]): Line => ({
  by,
  cells: new Map(),
  missing: new Set(),
});

const lineKey = (types: readonly CommonType[], by: readonly CommonValue[]) =>
  JSON.stringify(by.map((value, i) => valueKey(types[i] ?? "text", value)));

/** Las líneas de la respuesta: la de cada total con todos los cortes. */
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

/** El valor de cada total en un grupo, por su línea y su moneda. */
type Totals = ReadonlyMap<string, MeasureRow>;
const totalKey = (line: string, currency: string | null) => `${currency ?? ""}${line}`;
function indexed(result: MeasureResult, types: readonly CommonType[]): Totals {
  return new Map(result.rows.map((row) => [totalKey(lineKey(types, row.by), row.currency), row]));
}

/** La cuenta de una columna con acumulado, por su posición: sigue de una tanda de filas a la siguiente. */
type Sums = Map<number, ReturnType<FormulaResult["start"]>>;

/**
 * Si una fila no tiene con qué compararse: el 29 de febrero contra un año sin él. Ahí contar no da cero, porque
 * no hay dónde contar.
 */
function withoutPair(engine: Engine, { fact }: Slot): (by: readonly CommonValue[]) => boolean {
  const { compared } = fact;
  if (compared === null) return () => false;
  if (compared.fetch === null) return () => true;
  const rules = engine.prepared.model.time ?? null;
  const labels = fact.cuts.map(({ ofTime, target }) =>
    // Los valores de un calendario propio no se saben sin leerlo.
    ofTime && target !== null && target.kind !== "calendar"
      ? comparedLabels(compared, levelOf(target), rules)
      : null,
  );
  return (by) =>
    labels.some((known, i) => known !== null && by.length > 0 && !known.has(String(by[i])));
}

/**
 * Pone las cifras en sus líneas. `rest`: es la fila del resto, donde cada total ya llegó sin cortes. `sums`:
 * solo las medidas con acumulado, y las líneas ya vienen en el orden de la respuesta; sin él, las demás.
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
  /** Si el total `key` no tiene otro período que mirar en esa línea. */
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
    /** Un total en la línea `line`. */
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
      // En una línea sin filas (la abrió otra medida, o el otro período) a la cuenta no le falta nada. Separada
      // por moneda, tampoco hay cuenta que hacer. Un acumulado sí sigue: ahí vale lo que llevaba.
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

/** Ordena como pide la pregunta; los empates, y sin orden, por los cortes. El vacío va al final. */
function sorted(
  prepared: Prepared,
  lines: readonly Line[],
  types: readonly CommonType[],
  columns: readonly OutputColumn[],
): Line[] {
  const collator = new Intl.Collator(prepared.input.workspace.locale);
  const keys: { type: CommonType; direction: 1 | -1; of: (line: Line) => CommonValue }[] = [];
  const names = prepared.question.by.map((one) => one.dimension);
  for (const { field, direction } of prepared.question.sort) {
    const turn = direction === "asc" ? 1 : -1;
    const cut = names.indexOf(field);
    if (cut >= 0) {
      keys.push({
        type: types[cut] ?? "text",
        direction: turn,
        of: (line) => line.by[cut] ?? null,
      });
      continue;
    }
    const matching = columns.flatMap((one, at) =>
      one.measure === field && one.column.part === undefined ? [{ one, at }] : [],
    );
    // Una moneda sin ninguna cifra (solo hubo en el otro período) no tiene qué ordenar.
    const filled = matching.filter(({ one, at }) =>
      lines.some((line) => (line.cells.get(at) ?? one.absent) !== null),
    );
    const [first, second] = filled;
    // Cifras en monedas distintas no se ordenan entre sí.
    if (second !== undefined) throw modelError("mixed_units", { name: field });
    if (first === undefined) continue;
    keys.push({
      type: first.one.column.type,
      direction: turn,
      of: (line) => line.cells.get(first.at) ?? first.one.absent,
    });
  }
  types.forEach((type, at) => {
    keys.push({ type, direction: 1, of: (line) => line.by[at] ?? null });
  });
  const orders = keys.map(({ type, direction, of }) => {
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
    for (const order of orders) {
      const found = order(a, b);
      if (found !== 0) return found;
    }
    return 0;
  });
}

/** Las tablas que lee un grupo de medidas: la suya y las que alcanza por sus relaciones. */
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

async function answer(input: ModelEngineInput): Promise<DataModelAnswer> {
  let engine = await Engine.open(prepare(input));
  for (;;) {
    try {
      return await answerIn(engine);
    } catch (error) {
      // Cada vuelta tiene menos lugares que la anterior: termina.
      if (!(error instanceof OtherPlace)) throw error;
      engine = engine.within(error.locations);
    }
  }
}

/** Responde en un solo lugar: el primero que prefieren sus tablas, de los que tienen todas. */
async function answerIn(engine: Engine): Promise<DataModelAnswer> {
  const { prepared } = engine;
  const { question } = prepared;
  const planned = plan(engine);
  const { wants, groups, asked, facts, restricted } = planned;

  // Con una sola medida, que no se pueda dar es un error; con varias, va vacía y se avisa.
  const [only, ...more] = question.measures;
  const alone = only === undefined ? undefined : asked.get(wantKey({ name: only, moved: false }));
  if (more.length === 0 && only !== undefined && alone?.kind === "unavailable") {
    const { reason, name } = alone.unavailable;
    throw modelError(reason, { measure: only, ...(name === null ? {} : { name }) });
  }

  for (const group of groups) engine.expect(tablesOf(prepared, group));

  const results = new Map<string, MeasureResult>();
  /** Los que salen con todos los cortes de la pregunta: dicen qué filas tiene la respuesta. */
  const whole: MeasureResult[] = [];
  for (const group of groups) {
    for (const [key, result] of await runGroup(engine, group)) {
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
  // Sin cortes hay siempre una fila, si alguna medida se pudo calcular.
  if (question.by.length === 0 && lines.size === 0 && results.size > 0) {
    lines.set(lineKey(types, []), newLine([]));
  }
  fill(engine, planned, columns, lines.values(), types, results, false);
  let ordered = sorted(prepared, [...lines.values()], types, columns);

  const notices: DataModelNotice[] = [];
  const sums: Sums = new Map();
  let restRow: number | null = null;
  /** Las cifras que en la fila del resto no se pueden dar. */
  const noRest = new Set<string>();
  const { limit } = question;
  if (limit !== null && ordered.length > limit.count) {
    const top = ordered.slice(0, limit.count);
    ordered = top;
    // Un acumulado suma las filas como quedaron: después de ordenarlas y cortarlas (ADR 0160).
    fill(engine, planned, columns, top, types, results, false, sums);
    if (limit.rest && question.by.length > 0) {
      if (types.some((type) => type === "float" || type === "binary" || type === "json")) {
        throw questionError("rest_not_in_source");
      }
      const rest = new Map<string, MeasureResult>();
      for (const group of groups) {
        // La fila del resto de una foto sumaría fotos de fechas distintas.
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
        // Un `TOTAL` no deja fuera lo ya contado: en esta fila, sin ningún corte que conservar, es el de todo.
        const found = await runGroup(engine, {
          ...group,
          ...(group.whole
            ? { rest: top.map((line) => line.by) }
            : { fact: { ...group.fact, cuts: [] } }),
        }).catch((error: unknown) => {
          // Sin los grupos a la vista la misma pregunta cupo: los que no caben en la fuente son estos.
          throw hasTooManyValues(error) ? questionError("rest_not_in_source") : error;
        });
        for (const [key, result] of found) rest.set(key, result);
      }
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
    // Lo que no se puede dar en ningún período se dice una vez.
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

  const cuts = question.by.map(
    ({ dimension, level }, i): DataModelAnswerColumn => ({
      name: dimension,
      role: "dimension",
      type: types[i] ?? "text",
      ...(level === undefined ? {} : { level }),
      ...(masked[i] === true ? { masked: true as const } : {}),
      // Una fecha cortada por un nivel ya no es la columna.
      ...(level === undefined && masked[i] !== true ? dimensionShape(prepared, dimension) : {}),
    }),
  );
  const valueAt = (line: Line, row: number, at: number): CommonValue => {
    const column = columns[at];
    if (column === undefined || line.cells.has(at)) return line.cells.get(at) ?? null;
    const { from, absent } = column;
    if (typeof from === "string") {
      // Una medida que no se calculó va vacía, también donde contar daría cero.
      return row === restRow && noRest.has(from) ? null : absent;
    }
    const side = (one: number) => ({
      type: columns[one]?.column.type ?? "decimal",
      value: valueAt(line, row, one),
    });
    const { delta, ratio } = compareValues(side(from.value), side(from.comparison)).variation;
    return column.column.part === "change" ? ratio : delta;
  };
  const { period } = engine;
  return {
    columns: [...cuts, ...columns.map((one) => one.column)],
    rows: ordered.map((line, row) => [
      ...line.by,
      ...columns.map((_, at) => valueAt(line, row, at)),
    ]),
    restRow,
    comparison: period && {
      current: period.current,
      compared: period.fetch,
      inProgress: period.inProgress,
      unpaired: period.unpaired,
    },
    notices,
  };
}

type MeasureNotice = Extract<DataModelNotice, { readonly measure: string }>;

/**
 * Los avisos de los totales de una fórmula, dichos de ella y una vez cada uno. Dos totales de la misma
 * tabla avisan de las mismas filas: queda el que cuenta más. Lo que un total dejó fuera en plata no es lo
 * que le falta a la fórmula: va sin monto.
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

/** Responde una pregunta a un modelo. Los errores son `AppError` con `details.reason` estable. */
export async function answerModelQuestion(input: ModelEngineInput): Promise<DataModelAnswer> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await answer(input);
    } catch (error) {
      // Los datos cambiaron mientras se calculaba: se calcula otra vez, entero.
      if (!(error instanceof StaleRange)) throw error;
    }
  }
  throw new AppError("conflict", "The data changed while the question was being answered", {
    details: { reason: "data_changed" },
  });
}
