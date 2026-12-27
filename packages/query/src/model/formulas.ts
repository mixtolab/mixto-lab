/**
 * Una medida por fórmula frente a una pregunta (ADR 0228, punto 7, y ADR 0251): qué totales necesita, en
 * qué cortes, y la cuenta entre ellos.
 *
 * Un total es lo que resume la fuente: una medida del modelo que junta una columna, o un resumen escrito en
 * la fórmula (`SUM(...)`). Cada uno se pide como una medida más de su tabla, con las reglas de siempre
 * (caminos, permisos, fotos, moneda); lo que va entre totales se calcula aquí, exacto, después.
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
  compileFinal,
  emptyOperands,
  expandFormula,
  FORMULA_FUNCTIONS,
  type FormulaCallNode,
  type FormulaColumnNode,
  type FormulaKind,
  type FormulaMagnitude,
  type FormulaNode,
  type FormulaSummaryReader,
  type FormulaValue,
  isCut,
  planFormulas,
  printFormula,
  runningTotal,
  shownMagnitude,
  simpleMagnitude,
} from "@mixto/core/formula";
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
import { spotKey } from "./source";

/** Lo que resume la fuente para una fórmula. */
export type Leaf =
  | { readonly kind: "measure"; readonly table: string; readonly name: string }
  | { readonly kind: "summary"; readonly table: string; readonly summary: ModelSummary };

/** Un total que la fórmula pide: cuál y por qué cortes de la pregunta. */
export interface NeededTotal {
  readonly leaf: string;
  readonly cuts: readonly number[];
  /** En el período con que se compara la pregunta. */
  readonly compared: boolean;
  /** No es plata, pero sale separado por esta moneda porque la fórmula lo junta con un monto que sí. */
  readonly apart?: ModelCurrency;
}

/** Una fórmula lista para pedir sus totales. */
export interface FormulaRequest {
  readonly name: string;
  /** La fórmula entera, con una medida por cada total. */
  readonly formula: FormulaNode;
  readonly leaves: ReadonlyMap<string, Leaf>;
  readonly totals: readonly NeededTotal[];
  /** Los totales que se suman de una fila a la siguiente (`RUNNING`). */
  readonly accumulated: ReadonlySet<string>;
  /** La fórmula de cada medida por fórmula que entra, sin desplegar. */
  readonly definitions: ReadonlyMap<string, FormulaNode>;
  /** De qué medida es cada una. */
  readonly owners: ReadonlyMap<string, string>;
}

export type FormulaRead =
  | { readonly kind: "ok"; readonly request: FormulaRequest }
  | { readonly kind: "unavailable"; readonly unavailable: Unavailable };

const unavailable = (reason: DataModelErrorCode, name: string | null = null) =>
  ({ kind: "unavailable", unavailable: { reason, name } }) as const;

// Un nombre del modelo nunca lleva comillas: estos no chocan con ninguno, ni entre ellos.
const formulaTag = (name: string) => JSON.stringify(["formula", name]);
export const measureTag = (name: string) => JSON.stringify(["measure", name]);
const named = (name: string): FormulaNode => ({ kind: "measure", name });

/** Los cortes de la pregunta, como los nombra una fórmula. */
export const questionCuts = (engine: Engine): FormulaColumnNode[] =>
  engine.prepared.question.by.map(({ dimension }) => ({ kind: "column", name: dimension }));

export function readFormula(engine: Engine, name: string): FormulaRead {
  const { prepared } = engine;
  const { model } = prepared;
  if (prepared.brokenMeasures.has(name)) return unavailable("unknown_name");
  const leaves = new Map<string, Leaf>();
  const definitions = new Map<string, FormulaNode>();
  let unreachable = false;
  const calendar = model.time?.calendar?.table;
  // Al calendario se llega por la fecha de la tabla.
  const reaches = (from: string, to: string) =>
    from === to ||
    (to === calendar && factDate(engine, from) !== null) ||
    prepared.route(from, to).kind !== "none";

  /** Cada resumen y cada medida, por el nombre de su total. */
  const define = (owner: string): FormulaNode => {
    const known = definitions.get(formulaTag(owner));
    if (known !== undefined) return known;
    const measure = model.measures[owner];
    const kinds = prepared.formulas.get(owner);
    if (measure === undefined || !isFormulaMeasure(measure) || kinds === undefined) {
      throw modelError("unknown_name", { name: owner });
    }
    const replace = (node: FormulaNode): FormulaNode => {
      if (node.kind === "measure") {
        const used = model.measures[node.name];
        if (used === undefined) throw modelError("unknown_name", { name: node.name });
        if (isFormulaMeasure(used)) return named(formulaTag(node.name));
        const tag = measureTag(node.name);
        leaves.set(tag, { kind: "measure", table: used.table, name: node.name });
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
      // El mismo resumen en dos medidas es el mismo total solo si dicen lo mismo de él.
      const tag = JSON.stringify([
        "summary",
        printFormula(node),
        overTime ?? null,
        currency ?? null,
      ]);
      leaves.set(tag, { kind: "summary", table, summary: { node, kinds, currency, overTime } });
      return named(tag);
    };
    const written = replace(measure.value.formula);
    definitions.set(formulaTag(owner), written);
    return written;
  };

  const owners = new Map(Object.keys(model.measures).map((one) => [formulaTag(one), one]));
  const expanded = expandFormula(named(formulaTag(name)), (node) => {
    if (node.kind !== "measure" || leaves.has(node.name)) return null;
    const owner = owners.get(node.name);
    return owner === undefined ? null : { key: node.name, name: owner, formula: define(owner) };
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
    request: { name, formula, leaves, totals, accumulated, definitions, owners },
  };
}

/** De dónde sale la moneda de un total, para saber si dos están en la misma. */
function currencyName({ currency }: MeasurePlan): string {
  if (currency === null) return "";
  if (currency.kind === "fixed") return currency.currency;
  return JSON.stringify([currency.columns.map(spotKey), currency.fallback]);
}

/** Si un total es un monto, o va dividido por uno. */
function isMoney(leaf: Leaf, { format }: MeasurePlan): boolean {
  if (leaf.kind === "measure") return format?.kind === "currency";
  const magnitude = summedMagnitude(leaf.summary);
  return [magnitude?.of, magnitude?.per].some((one) => one?.kind === "currency");
}

/**
 * Cómo salen los totales de una fórmula cuando nadie pidió una moneda. `by`: separados por la de cada fila, y
 * entonces todos, también los que no son plata (`apart`): si no, un monto en una moneda se dividiría por la
 * cuenta de las filas de todas. `mixed`: hay montos de más de una parte, y no hay una columna donde poner el
 * resultado.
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

/** El total que de verdad se pide. */
export const separated = (total: NeededTotal, separation: Separation): NeededTotal =>
  separation.kind === "by" && separation.apart.has(total.leaf)
    ? { ...total, apart: separation.currency }
    : total;

/** Lo que da la fórmula en una fila de la respuesta. */
export interface FormulaCell {
  readonly value: FormulaValue;
  /** Si a la cuenta entre totales le faltaba una parte y otra no. */
  readonly missing: boolean;
}

export interface FormulaResult {
  readonly type: CommonType;
  /** En qué moneda queda, si es un monto y no sale separada por moneda. */
  readonly currency: string | null;
  readonly unit: string | null;
  /** Sin moneda pedida, los montos salen separados por la de cada fila, y la fórmula también. */
  readonly split: boolean;
  /** Si el resultado es un monto. */
  readonly money: boolean;
  /** Si lleva un acumulado: hay que darle las filas de la respuesta en orden. */
  readonly ordered: boolean;
  /** Empieza la cuenta de una columna de la respuesta. Los acumulados parten vacíos. */
  readonly start: () => (read: FormulaSummaryReader) => FormulaCell;
  /** Qué total es cada posición que pide `value`. */
  readonly totalAt: (grouping: number, summary: number) => NeededTotal;
}

/**
 * La cuenta entre totales, cuando ya se sabe cómo llega cada uno. Se revisa otra vez con la moneda en que
 * de verdad llegan: dos montos en monedas distintas que nadie pidió convertir no se juntan. Un monto que se
 * puede convertir junto a un número escrito ya lo rechazó la revisión del modelo.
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
    // Solo llega aquí un corte de `TOTAL`.
    column: () => ({ type: "text", magnitude: null }) as const,
    table: () => false,
    variable: () => null,
  };
  const known = new Map<string, FormulaKind | null>();
  /** Medida por medida, porque cada una puede ponerle nombre a su unidad. */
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
        // Un corte de `TOTAL`: el revisor pregunta si con ese nombre también hay una medida.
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
  // Los tipos y los niveles ya se revisaron contra los datasets: lo único que puede fallar es la moneda.
  const kind = kindOf(formulaTag(name), name);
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
  const start = () => {
    /** Los acumulados, de adentro hacia afuera: uno puede sumar a otro. */
    const sums = new Map<
      string,
      { step: (read: FormulaSummaryReader) => void; so: FormulaValue }
    >();
    const compile = (node: FormulaNode, kinds: ReadonlyMap<FormulaNode, FormulaKind>) => {
      const running = (at: FormulaCallNode) => {
        const key = printFormula(at);
        const known = sums.get(key);
        if (known !== undefined) return () => known.so;
        const [first] = at.args;
        if (first === undefined) throw modelError("unknown_name", { name });
        const inner = compile(first, kinds);
        const add = runningTotal();
        const sum = {
          so: null as FormulaValue,
          step: (read: FormulaSummaryReader) => {
            sum.so = add(inner(read));
          },
        };
        sums.set(key, sum);
        return () => sum.so;
      };
      return compileFinal(node, { plan, cuts, kinds, settings, running });
    };
    const value = compile(formula, kinds);
    const missing = flag === null || flagKinds === null ? null : compile(flag, flagKinds);
    return (read: FormulaSummaryReader): FormulaCell => {
      for (const { step } of sums.values()) step(read);
      return { value: value(read), missing: missing !== null && missing(read) === true };
    };
  };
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
