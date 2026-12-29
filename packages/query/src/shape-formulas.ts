/**
 * Las fórmulas de un widget sin modelo de datos (ADR 0274): qué piden, y los resúmenes que el servidor hace
 * sobre un resultado que cabe entero. Con uno que no cabe, los hace la fuente (`source-shape.ts`). La cuenta
 * entre totales es la misma en los dos caminos (`formula-cells.ts`).
 *
 * Una fórmula que nombra una columna que a quien pide le llega vacía no se calcula, ni sus resúmenes:
 * `IFEMPTY(SUM([sueldo]), 0)` no da cero, llega vacía y marcada (ADR 0228, punto 10).
 */
import type { CommonType, CommonValue } from "@mixto/connectors";
import {
  AppError,
  calculatedInputs,
  FORMULA_VARIABLE_TYPES,
  type PageShape,
  type PageVariableType,
  zoneClock,
} from "@mixto/core";
import type { Magnitude } from "@mixto/core/format";
import {
  type CheckedFormula,
  checkFormula,
  compare,
  compareValues,
  compileFormula,
  decimalValue,
  divide,
  type Exact,
  emptyOperands,
  exactOf,
  exactOfFloat,
  expandFormula,
  FORMULA_FUNCTIONS,
  type FormulaCallNode,
  type FormulaColumnNode,
  type FormulaKind,
  type FormulaNode,
  type FormulaPlan,
  type FormulaProblem,
  type FormulaScope,
  type FormulaSettings,
  type FormulaSummaryReader,
  type FormulaType,
  type FormulaValue,
  finite,
  formulaStorageProblem,
  isExact,
  namesIn,
  planFormulas,
  printFormula,
  readValue,
  runningTotal,
  shownMagnitude,
  simpleMagnitude,
  writeValue,
} from "@mixto/core/formula";
import type { ResultColumn } from "./access";
import { isCalendarDate } from "./dates";
import { type FormulaCell, startFormulaCells } from "./formula-cells";

export type PageCalculated = NonNullable<PageShape["calculated"]>[number];
export type PageMeasure = NonNullable<PageShape["measures"]>[number];
type FormulaSpec = Extract<PageCalculated, { op: "formula" }>;

/** Lo que una fórmula necesita saber y no está en el resultado. Viaja al hilo de formas: es JSON. */
export interface ShapeFormulaContext {
  /** El día de hoy en la zona del espacio, resuelto una sola vez por pedido. */
  readonly today: string;
  /** El primer día de la semana: 1 lunes … 7 domingo. */
  readonly weekStart: number;
  /**
   * En qué está cada columna del dataset, según su ajuste (`magnitudeOf`), o `null` si no lo dice. Una
   * columna que una fórmula nombra y no está aquí es una falla de quien llama: así dólares y pesos no se
   * suman porque a alguien se le olvidó decirlo.
   */
  readonly columns: Readonly<
    Record<string, { readonly magnitude: Magnitude | null; readonly varies?: boolean }>
  >;
  /** El tipo con que la página declara cada variable que nombran las fórmulas. */
  readonly variables: Readonly<Record<string, PageVariableType>>;
}

export interface FormulaSourceColumn {
  readonly type: CommonType;
  readonly masked: boolean;
}

export type FormulaFieldProblem = (
  field: string,
  problem:
    | { readonly kind: "unknown_field"; readonly name: string }
    | { readonly kind: "wrong_type"; readonly name: string }
    | { readonly kind: "unknown_variable"; readonly name: string }
    | { readonly kind: "invalid_value"; readonly name: string }
    | { readonly kind: "formula"; readonly reason: string; readonly path: string },
) => AppError;

export interface FormulaFieldsInput {
  readonly calculated: readonly PageCalculated[];
  /** Si la forma agrupa o resume. Si no, una fórmula va fila por fila. */
  readonly aggregated: boolean;
  readonly groupBy: readonly string[];
  readonly measures: readonly PageMeasure[];
  /** Una columna del dataset, o `null` si no está o quien pide no la ve: no se distinguen. */
  readonly column: (name: string) => FormulaSourceColumn | null;
  /** El tipo con que sale una medida de la forma. */
  readonly output: (name: string) => FormulaSourceColumn | null;
  readonly timezone: string;
  readonly values: Readonly<Record<string, unknown>>;
  readonly context: ShapeFormulaContext | undefined;
  readonly problem: FormulaFieldProblem;
  /**
   * Si hay un período con que comparar (`COMPARED`, `CHANGE`, ADR 0283). Sin él, una fórmula que lo mira
   * no se calcula: llega vacía y con el aviso `comparison_required`.
   */
  readonly compared?: boolean | undefined;
}

/** Un campo calculado por una fórmula, listo para llenar su columna. */
export interface FormulaField {
  readonly name: string;
  readonly type: CommonType;
  readonly masked: boolean;
  /** En qué está, para mostrarla. */
  readonly magnitude: Magnitude | null;
  /** Las medidas de la forma que lee; sin agrupar, las columnas y los calculados. */
  readonly inputs: readonly string[];
  /** Variables sin elegir que usa. */
  readonly emptyVariables: readonly string[];
  /** La fórmula desplegada, y cuándo avisar de un vacío. */
  readonly formula: FormulaNode;
  readonly flag: FormulaNode | null;
  /** Mira el período con que se compara y no hay ninguno: no se calcula (ADR 0283). */
  readonly unavailable?: "comparison_required";
}

/** Si una fórmula mira el período con que se compara. */
export const looksAtComparison = (node: FormulaNode): boolean =>
  node.kind === "call" &&
  (node.fn === "compared" || node.fn === "change" || node.args.some(looksAtComparison));

/** Un resumen que solo sirve para avisar: cuántas filas quedaron a medias, y por qué columna. */
export interface EmptyCount {
  readonly field: string;
  readonly summary: FormulaCallNode;
  /** `null`: todas las que quedaron a medias. */
  readonly column: string | null;
}

export interface FormulaFields {
  readonly fields: ReadonlyMap<string, FormulaField>;
  /** Los totales que piden, juntas. Vacío si la forma no agrupa. */
  readonly plan: FormulaPlan;
  /** Las agrupaciones del plan que no son la de la forma, por su posición. */
  readonly others: readonly number[];
  /**
   * La posición de la agrupación de la forma, o -1 si ningún resumen la pide. Es del período de la
   * pregunta: la misma en el que se compara es otra (`compared`).
   */
  readonly own: number;
  readonly cuts: readonly FormulaColumnNode[];
  readonly counts: readonly EmptyCount[];
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  readonly settings: FormulaSettings;
  readonly variable: (name: string) => FormulaValue;
  /** Las variables que nombran, con su valor. */
  readonly variables: ReadonlyMap<
    string,
    { readonly type: FormulaType; readonly value: FormulaValue }
  >;
}

const call = (fn: string, ...args: FormulaNode[]): FormulaCallNode => ({ kind: "call", fn, args });
const field = (name: string): FormulaNode => ({ kind: "measure", name });
const NOTHING: FormulaPlan = { groupings: [] };

/** Nada elegido: lo mismo que en un filtro. */
const isEmptyChoice = (value: unknown): boolean =>
  value === null || value === undefined || value === "";

const NUMBERS: ReadonlySet<CommonType> = new Set(["integer", "decimal", "float"]);

/** Una medida conserva la moneda o la unidad de su columna si es un valor de ella; contar no. */
const KEEPS_MAGNITUDE: ReadonlySet<string> = new Set(["sum", "avg", "min", "max"]);

/** Las fórmulas de una forma, revisadas contra las columnas de verdad. `null` si no tiene ninguna. */
export function prepareFormulas(input: FormulaFieldsInput): FormulaFields | null {
  const formulas = input.calculated.filter((c): c is FormulaSpec => c.op === "formula");
  if (formulas.length === 0) return null;
  const { context, aggregated, problem } = input;
  if (context === undefined) {
    throw new AppError("internal", "The shape has formulas and nobody said how to calculate them");
  }
  const zone = zoneClock(input.timezone);
  const settings: FormulaSettings = { zone, weekStart: context.weekStart, today: context.today };

  // ── Variables ──
  const values = new Map<string, { readonly type: FormulaType; readonly value: FormulaValue }>();
  const variableOf = (owner: string, name: string) => {
    const known = values.get(name);
    if (known !== undefined) return known;
    const declared = Object.hasOwn(context.variables, name) ? context.variables[name] : undefined;
    const type: FormulaType | undefined =
      declared !== undefined && Object.hasOwn(FORMULA_VARIABLE_TYPES, declared)
        ? FORMULA_VARIABLE_TYPES[declared as keyof typeof FORMULA_VARIABLE_TYPES]
        : undefined;
    if (type === undefined || !Object.hasOwn(input.values, name)) {
      throw problem(owner, { kind: "unknown_variable", name });
    }
    const raw = input.values[name];
    const value = isEmptyChoice(raw) ? null : variableValue(type, raw);
    if (value === undefined) throw problem(owner, { kind: "invalid_value", name });
    const made = { type, value };
    values.set(name, made);
    return made;
  };

  // ── Lo que existe ──
  const measures = new Map(input.measures.map((m) => [m.name, m]));
  const magnitudeOf = (name: string) => {
    if (!Object.hasOwn(context.columns, name)) {
      throw new AppError("internal", "Nobody said in what unit a column of a formula is");
    }
    return context.columns[name] ?? { magnitude: null };
  };
  const columnOf = (name: string) => {
    const found = input.column(name);
    if (found === null) return null;
    const { magnitude, varies } = magnitudeOf(name);
    return { type: found.type, magnitude, ...(varies === undefined ? {} : { varies }) };
  };
  const measureKind = (measure: PageMeasure): ReturnType<FormulaScope["measure"]> => {
    const type = input.output(measure.name)?.type;
    if (type === undefined) return null;
    const from =
      measure.agg !== "count_rows" && KEEPS_MAGNITUDE.has(measure.agg)
        ? magnitudeOf(measure.field)
        : { magnitude: null };
    return { type, level: "total", magnitude: simpleMagnitude(from.magnitude, from.varies) };
  };

  const fail = (owner: string, problems: readonly FormulaProblem[]): AppError => {
    const [first] = problems;
    const name = String(first?.params.name ?? "");
    // Una columna que no está o que quien pide no ve responde lo mismo que en el resto de la forma.
    if (first?.reason === "unknown_name") return problem(owner, { kind: "unknown_field", name });
    return problem(owner, {
      kind: "formula",
      reason: first?.reason ?? "syntax",
      path: first?.path ?? "",
    });
  };
  const wrongLevel = (owner: string) =>
    problem(owner, { kind: "formula", reason: "wrong_level", path: "" });
  const scopeOf = (owner: string): Pick<FormulaScope, "column" | "table" | "variable"> => ({
    column: (name, table) => (table === undefined ? columnOf(name) : null),
    table: () => false,
    variable: (name) => ({ type: variableOf(owner, name).type }),
  });
  const accept = (owner: string, checked: CheckedFormula) => {
    if (!checked.ok) throw fail(owner, checked.problems);
    return checked;
  };

  const kinds = new Map<FormulaNode, FormulaKind>();
  const fields = new Map<string, FormulaField>();
  const keep = (checked: { readonly kinds: ReadonlyMap<FormulaNode, FormulaKind> }) => {
    for (const [node, kind] of checked.kinds) kinds.set(node, kind);
  };
  const emptyVariablesOf = (names: readonly { readonly name: string }[]) =>
    names.flatMap(({ name }) => (values.get(name)?.value === null ? [name] : []));
  const fixed = (node: FormulaNode) => kinds.get(node)?.level === "value";
  const made = (
    owner: string,
    kind: FormulaKind,
    rest: Pick<FormulaField, "masked" | "inputs" | "emptyVariables" | "formula" | "flag"> &
      Pick<Partial<FormulaField>, "unavailable">,
  ) => {
    fields.set(owner, {
      name: owner,
      type: kind.type,
      magnitude: shownMagnitude(kind.magnitude),
      ...rest,
    });
  };

  for (const { name, formula } of formulas) {
    const stored = formulaStorageProblem(formula);
    if (stored !== null) throw problem(name, { kind: "formula", reason: stored, path: "" });
  }

  // ── Fila por fila ──
  if (!aggregated) {
    /** Cada calculado anterior es una columna más de la fila, con el valor que ya tiene. */
    const before = new Map<
      string,
      FormulaSourceColumn & { readonly magnitude: Magnitude | null; readonly varies?: boolean }
    >();
    const inRow = (one: string) => {
      const found = before.get(one);
      if (found !== undefined) return found;
      const column = columnOf(one);
      return column && { ...column, masked: input.column(one)?.masked === true };
    };
    for (const spec of input.calculated) {
      const { name } = spec;
      // Un nombre repetido lo dice el motor de forma, con todos los campos a la vista.
      if (before.has(name)) continue;
      const declared = (one: string) => {
        if (!before.has(one)) throw problem(name, { kind: "unknown_field", name: one });
      };
      if (spec.op !== "formula") {
        const from = (spec.op === "ratio" ? [spec.numerator, spec.denominator] : [spec.field]).map(
          inRow,
        );
        const [first] = from;
        const masked = from.some((one) => one?.masked === true);
        // Un nombre que no está lo dice el motor de forma, que revisa estas cuentas.
        if (spec.op === "cumulative" && first) before.set(name, { ...first, masked });
        else before.set(name, { type: "float", magnitude: null, masked });
        continue;
      }
      // Una fórmula anterior se despliega: guardada, un precio por kilo ya no dice que es por kilo.
      const expanded = expandFormula(asColumns(spec.formula, declared), (node) => {
        const inner = node.kind === "column" ? fields.get(node.name) : undefined;
        return inner ? { key: inner.name, name: inner.name, formula: inner.formula } : null;
      });
      if (!expanded.ok) throw fail(name, [expanded.problem]);
      const { formula, names: used } = expanded;
      const scope: FormulaScope = {
        ...scopeOf(name),
        column: (one, table) => (table === undefined ? inRow(one) : null),
        measure: () => null,
      };
      const checked = accept(name, checkFormula(formula, scope));
      if (checked.level !== "row" && checked.level !== "value") throw wrongLevel(name);
      keep(checked);
      const masked = used.columns.some((one) => inRow(one.name)?.masked === true);
      const flag = masked ? null : emptyOperands(formula, fixed);
      if (flag !== null) keep(accept(name, checkFormula(flag, scope)));
      before.set(name, {
        type: checked.type,
        magnitude: shownMagnitude(checked.magnitude),
        ...(checked.magnitude?.varies ? { varies: true } : {}),
        masked,
      });
      made(name, checked, {
        masked,
        inputs: used.columns.map((one) => one.name),
        emptyVariables: emptyVariablesOf(used.variables),
        formula,
        flag,
      });
    }
    return {
      fields,
      plan: NOTHING,
      others: [],
      own: -1,
      cuts: [],
      counts: [],
      kinds,
      settings,
      variable: (name) => values.get(name)?.value ?? null,
      variables: values,
    };
  }

  // ── Por grupo ──
  /** Los calculados ya declarados: en qué queda cada uno y qué dice, escrito como una fórmula. */
  const known = new Map<string, { readonly kind: FormulaKind; readonly formula: FormulaNode }>();
  /** Una cuenta fija que el lenguaje no admite (acumular un valor fijo): solo estorba si se la nombra. */
  const refused = new Map<string, readonly FormulaProblem[]>();
  const kindOf = (name: string): ReturnType<FormulaScope["measure"]> => {
    const measure = measures.get(name);
    if (measure !== undefined) return measureKind(measure);
    const kind = known.get(name)?.kind;
    if (kind === undefined) return null;
    const level = kind.level === "total" ? "total" : "result";
    return { type: kind.type, level, magnitude: kind.magnitude };
  };

  function written(spec: PageCalculated): FormulaNode {
    switch (spec.op) {
      case "ratio":
        return call("divide", field(spec.numerator), field(spec.denominator));
      case "share": {
        const whole =
          kindOf(spec.field)?.level === "total"
            ? call("total", field(spec.field))
            : wholeOf(spec.field);
        return call("divide", field(spec.field), whole);
      }
      case "cumulative":
        return call("running", field(spec.field));
      case "formula":
        return spec.formula;
    }
  }
  /**
   * El total de un campo que ya mira toda la respuesta, para su participación. `TOTAL` no lo acepta, pero
   * el motor de forma sí lo define: el de un acumulado es el de lo que acumula, y el de una cuenta, la
   * misma cuenta entre los totales de sus partes.
   */
  const wholes = new Map<string, FormulaNode>();
  function wholeOf(name: string): FormulaNode {
    const before = wholes.get(name);
    if (before !== undefined) return before;
    const formula = measures.has(name) ? undefined : known.get(name)?.formula;
    const made = formula === undefined ? call("total", field(name)) : whole(formula);
    wholes.set(name, made);
    return made;
  }
  function whole(node: FormulaNode): FormulaNode {
    if (node.kind === "measure") return wholeOf(node.name);
    if (node.kind !== "call") return node;
    const use = FORMULA_FUNCTIONS.get(node.fn)?.use;
    if (use === "summary") return call("total", node);
    const [first] = node.args;
    if (use === "context" && first !== undefined) return whole(first);
    return { ...node, args: node.args.map(whole) };
  }

  for (const spec of input.calculated) {
    const { name } = spec;
    // Un nombre repetido lo dice el motor de forma, con todos los campos a la vista.
    if (measures.has(name) || known.has(name) || refused.has(name)) continue;
    if (spec.op !== "formula") {
      // Lo mismo que revisa el motor de forma, y con su mismo problema.
      for (const one of calculatedInputs(spec)) {
        const kind = kindOf(one);
        if (kind === null) throw problem(name, { kind: "unknown_field", name: one });
        if (!NUMBERS.has(kind.type)) throw problem(name, { kind: "wrong_type", name: one });
      }
    }
    const formula = written(spec);
    const checked = checkFormula(formula, {
      ...scopeOf(name),
      measure: (one) => {
        const why = refused.get(one);
        if (why !== undefined) throw fail(name, why);
        return kindOf(one);
      },
    });
    if (!checked.ok && spec.op !== "formula") {
      refused.set(name, checked.problems);
      continue;
    }
    const { type, level, magnitude } = accept(name, checked);
    if (level === "row") throw wrongLevel(name);
    known.set(name, { kind: { type, level, magnitude }, formula });
  }

  const cuts = input.groupBy.map((name): FormulaColumnNode => ({ kind: "column", name }));
  const live: { readonly name: string; readonly formula: FormulaNode }[] = [];
  for (const { name } of formulas) {
    const own = known.get(name);
    if (own === undefined) continue;
    const { kind } = own;
    const expanded = expandFormula(own.formula, (node) => {
      if (node.kind !== "measure" || measures.has(node.name)) return null;
      const inner = known.get(node.name);
      return inner ? { key: node.name, name: node.name, formula: inner.formula } : null;
    });
    if (!expanded.ok) throw fail(name, [expanded.problem]);
    const used = expanded.names;
    // Los tipos de cada pieza, ya desplegada. Lo que se junta ya se revisó, medida por medida.
    const scope: FormulaScope = {
      ...scopeOf(name),
      column: (one, table) => {
        const found = table === undefined ? columnOf(one) : null;
        return found && { type: found.type, magnitude: null };
      },
      measure: (one) => {
        const measure = measures.get(one);
        const kindOfMeasure = measure === undefined ? null : measureKind(measure);
        return kindOfMeasure && { ...kindOfMeasure, magnitude: null };
      },
    };
    keep(accept(name, checkFormula(expanded.formula, scope)));
    const masked =
      used.columns.some((one) => input.column(one.name)?.masked === true) ||
      used.measures.some((one) => input.output(one.name)?.masked === true);
    // Sin un período con que comparar, lo que lo mira no se calcula: ni sus resúmenes se piden.
    const unavailable = !input.compared && looksAtComparison(expanded.formula);
    // De un resumen suelto, `emptyOperands` habla de sus filas: eso lo cuentan los avisos de más abajo.
    const flag =
      masked || unavailable || isSummary(expanded.formula)
        ? null
        : emptyOperands(expanded.formula, fixed);
    if (flag !== null) keep(accept(name, checkFormula(flag, scope)));
    made(name, kind, {
      masked,
      inputs: used.measures.map((one) => one.name),
      emptyVariables: emptyVariablesOf(used.variables),
      formula: expanded.formula,
      flag,
      ...(unavailable && !masked ? { unavailable: "comparison_required" as const } : {}),
    });
    if (!masked && !unavailable) live.push({ name, formula: expanded.formula });
  }

  const planned = planFormulas(
    // El aviso entre totales lee los mismos resúmenes que su fórmula.
    live.map(({ formula }) => formula),
    cuts,
  );
  if (!planned.ok) {
    const owner = live.at(-1)?.name ?? "";
    throw problem(owner, { kind: "formula", reason: planned.reason, path: "" });
  }
  const { plan } = planned;
  const own = plan.groupings.findIndex((one) => !one.compared && one.cuts.length === cuts.length);

  /** Por cada resumen, en qué filas quedó a medias. El mismo en dos fórmulas avisa en las dos. */
  const counts: EmptyCount[] = [];
  for (const { name, formula } of live) {
    for (const summary of summariesIn(formula)) {
      const flag = emptyOperands(summary, fixed);
      if (flag === null) continue;
      const count = (condition: FormulaNode, column: string | null) => {
        const node = call("countrows", condition);
        keep(accept(name, checkFormula(node, { ...scopeOf(name), measure: () => null })));
        counts.push({ field: name, summary: node, column });
      };
      count(flag, null);
      for (const { name: column } of namesIn(summary).columns) {
        count(call("and", flag, call("isempty", { kind: "column", name: column })), column);
      }
    }
  }
  return {
    fields,
    plan,
    own,
    others: plan.groupings.flatMap((_, at) => (at === own ? [] : [at])),
    cuts,
    counts,
    kinds,
    settings,
    variable: (name) => values.get(name)?.value ?? null,
    variables: values,
  };
}

/** Sin agrupar no hay medidas: lo que se nombra así es un calculado anterior, que es otra columna. */
function asColumns(node: FormulaNode, check: (name: string) => void): FormulaNode {
  if (node.kind === "measure") {
    check(node.name);
    return { kind: "column", name: node.name };
  }
  if (node.kind !== "call") return node;
  return { ...node, args: node.args.map((arg) => asColumns(arg, check)) };
}

const isSummary = (node: FormulaNode): boolean =>
  node.kind === "call" && FORMULA_FUNCTIONS.get(node.fn)?.use === "summary";

/**
 * Los resúmenes escritos en una fórmula, cada uno una vez. Los de adentro de `COMPARED` son del otro
 * período: sus filas no son las de la respuesta (el de `CHANGE` es también de este).
 */
function summariesIn(formula: FormulaNode): readonly FormulaCallNode[] {
  const found = new Map<string, FormulaCallNode>();
  const visit = (node: FormulaNode): void => {
    if (node.kind !== "call") return;
    if (isSummary(node)) found.set(printFormula(node), node);
    else if (node.fn !== "compared") node.args.forEach(visit);
  };
  visit(formula);
  return [...found.values()];
}

/** El valor elegido en una variable, o `undefined` si no es del tipo que ella declara. */
function variableValue(type: FormulaType, raw: unknown): FormulaValue | undefined {
  switch (type) {
    case "decimal": {
      // Lo que llega por la dirección web es texto; lo de la página, un número.
      if (typeof raw === "number" && Number.isFinite(raw)) return exactOfFloat(raw);
      return typeof raw === "string" ? (exactOf(raw) ?? undefined) : undefined;
    }
    case "boolean":
      return typeof raw === "boolean" ? raw : undefined;
    case "date":
      return isCalendarDate(raw) ? raw : undefined;
    default:
      return typeof raw === "string" ? raw : undefined;
  }
}

// ── Los resúmenes, en el servidor ──────────────────────────────────────────────────────

/** Un resumen a medio hacer: se le da el valor de cada fila que su condición deja pasar. */
interface Accumulator {
  add(value: FormulaValue): void;
  total(): FormulaValue;
}

const exactCount = (count: number): Exact => ({ n: BigInt(count), d: 1n, scale: 0 });

/** Con qué se sabe si dos valores son el mismo: un aproximado, por sus 15 cifras, como al compararlo. */
function sameKey(value: NonNullable<FormulaValue>): string {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return String(value);
  const text = decimalValue(isExact(value) ? value : exactOfFloat(value));
  const short = text.includes(".") ? text.replace(/\.?0+$/, "") : text;
  return short === "-0" ? "0" : short;
}

/** Cuál va antes. Un aproximado se compara entero: el menor de una columna es uno de sus valores. */
function order(a: NonNullable<FormulaValue>, b: NonNullable<FormulaValue>): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "object" && typeof b === "object") return compare(a, b);
  return compareValues(a, b);
}

function accumulator(fn: string): Accumulator {
  switch (fn) {
    case "sum": {
      const step = runningTotal();
      let last: FormulaValue = null;
      return {
        add: (value) => {
          last = step(value);
        },
        total: () => last,
      };
    }
    case "average": {
      const step = runningTotal();
      let last: FormulaValue = null;
      let count = 0;
      return {
        add: (value) => {
          if (value === null) return;
          last = step(value);
          count += 1;
        },
        total: () => averageOf(last, count),
      };
    }
    case "count":
    case "countrows": {
      let count = 0;
      return {
        add: (value) => {
          if (value !== null) count += 1;
        },
        total: () => exactCount(count),
      };
    }
    case "countunique": {
      const seen = new Set<string>();
      return {
        add: (value) => {
          if (value !== null) seen.add(sameKey(value));
        },
        total: () => exactCount(seen.size),
      };
    }
    case "min":
    case "max": {
      const sign = fn === "min" ? -1 : 1;
      let best: FormulaValue = null;
      return {
        add: (value) => {
          if (value !== null && (best === null || order(value, best) * sign > 0)) best = value;
        },
        total: () => best,
      };
    }
    default:
      throw new AppError("internal", "Not a summary of the catalog");
  }
}

/** Un promedio, desde su suma y su cuenta: exacto hasta el final si la columna lo es. */
export function averageOf(sum: FormulaValue, count: number): FormulaValue {
  if (sum === null || count === 0) return null;
  if (typeof sum === "number") return finite(sum / count);
  if (typeof sum === "object") return divide(sum, exactCount(count));
  throw new AppError("internal", "Only numbers have an average");
}

/** Qué fila mira y cuál no, y qué junta de cada una. */
function summaryReader(
  { kinds, settings, variable }: FormulaFields,
  summary: FormulaCallNode,
  read: (name: string) => (row: number) => FormulaValue,
): (row: number) => { readonly value: FormulaValue } | null {
  const rules = FORMULA_FUNCTIONS.get(summary.fn)?.args ?? [];
  // `COUNTROWS` sin tabla: su primer argumento es la condición.
  const skip = rules[0] === "table" && summary.args[0]?.kind !== "table" ? 1 : 0;
  const ruleOf = (i: number) => rules[i + skip] ?? "";
  const condition = summary.args.find((_, i) => ruleOf(i) === "boolean");
  const value = summary.args.find((_, i) => ruleOf(i) !== "boolean" && ruleOf(i) !== "table");
  const compile = (node: FormulaNode) => rowCalculation({ kinds, settings, variable }, node, read);
  const passes = condition === undefined ? null : compile(condition);
  const of = value === undefined ? () => true : compile(value);
  return (row) => (passes === null || passes(row) === true ? { value: of(row) } : null);
}

/** Una fórmula por fila, sobre las columnas que dé `read`. */
export function rowCalculation(
  { kinds, settings, variable }: Pick<FormulaFields, "kinds" | "settings" | "variable">,
  formula: FormulaNode,
  read: (name: string) => (row: number) => FormulaValue,
): (row: number) => FormulaValue {
  return compileFormula<number>(formula, {
    kinds,
    settings,
    division: "float",
    leaf: (node) => {
      if (node.kind === "column") return read(node.name);
      if (node.kind !== "variable") return null;
      const value = variable(node.name);
      return () => value;
    },
  });
}

/** Un valor del resultado, para calcular con él. Un entero o decimal de más de mil cifras no cabe. */
export const cellReader =
  (type: CommonType, cell: (row: number) => CommonValue) =>
  (row: number): FormulaValue =>
    readValue(cell(row), type);

/** De dónde lee la cuenta final cada total. */
export interface FormulaTotals {
  /** Los totales de un grupo de la respuesta. */
  readonly group: (group: number) => FormulaSummaryReader;
  /** Los de la fila del resto. */
  readonly rest: FormulaSummaryReader;
  /** Los de todas las filas que pasaron el filtro. */
  readonly all: FormulaSummaryReader;
  /** Cuánto dio cada conteo de `counts` en un grupo, o en el resto. */
  readonly counted: (count: number, group: number | "rest") => number;
}

/** Qué filas son de cada grupo de una agrupación. */
export interface GroupIndex {
  readonly count: number;
  /** El grupo de cada fila que pasó el filtro, por su lugar entre ellas. */
  readonly groupOf: ArrayLike<number>;
}

export interface FormulaTotalsInput {
  readonly prepared: FormulaFields;
  /** Las filas que pasaron el filtro. */
  readonly rows: readonly number[];
  readonly own: GroupIndex;
  /** Las filas agrupadas solo por esas columnas de `groupBy`, por su posición. */
  readonly groupBy: (cuts: readonly number[]) => GroupIndex;
  readonly column: (name: string) => (row: number) => FormulaValue;
  /** Una medida de la forma sobre esas filas. */
  readonly measure: (name: string, rows: readonly number[]) => FormulaValue;
  /** Una medida de la forma en un grupo de la respuesta, o en el resto. */
  readonly ownMeasure: (name: string, group: number | "rest") => FormulaValue;
  /**
   * Si estas filas son las del período con que se compara (ADR 0283): se cuentan solo las agrupaciones
   * de `COMPARED` y `CHANGE`, y `own` es la de todos los cortes. Sin él, solo las del período de la
   * pregunta.
   */
  readonly compared?: boolean | undefined;
}

/**
 * Los totales de las fórmulas sobre un resultado que cabe entero. Se recorren las filas una vez: cada
 * resumen se calcula una vez por fila y se junta en el grupo que le toca de cada agrupación.
 */
export function totalsOf(input: FormulaTotalsInput): FormulaTotals & {
  /** Junta las filas de los grupos que quedaron fuera del límite. */
  readonly addRest: (excluded: readonly number[]) => void;
  /** Los totales del grupo `group` de la agrupación `grouping` del plan, sin pasar por los de la forma. */
  readonly inGrouping: (grouping: number, group: number) => FormulaSummaryReader;
  /** Lo que dan sobre ninguna fila: un conteo es cero, una suma va vacía. */
  readonly none: FormulaSummaryReader;
} {
  const { prepared, rows, own } = input;
  const { plan } = prepared;
  const compared = input.compared === true;
  // Los avisos hablan de las filas de la respuesta, no de las del otro período.
  const counts = compared ? [] : prepared.counts;
  /** La agrupación de todos los cortes, en este período. */
  const ownAt = compared
    ? plan.groupings.findIndex((one) => one.compared && one.cuts.length === prepared.cuts.length)
    : prepared.own;
  const inScope = (at: number) => plan.groupings[at]?.compared === compared;
  const readers = new Map<string, (row: number) => { readonly value: FormulaValue } | null>();
  const readerOf = (summary: FormulaCallNode) => {
    const key = printFormula(summary);
    const known = readers.get(key) ?? summaryReader(prepared, summary, input.column);
    readers.set(key, known);
    return known;
  };
  const places = plan.groupings.map((grouping, at) => ({
    grouping,
    index: !inScope(at) ? null : at === ownAt ? own : input.groupBy(grouping.cuts),
  }));

  interface Task {
    readonly read: (row: number) => { readonly value: FormulaValue } | null;
    readonly fn: string;
    /** Por agrupación, un acumulador por grupo. */
    readonly targets: { readonly groupOf: ArrayLike<number>; readonly into: Accumulator[] }[];
    readonly whole: Accumulator;
    rest: Accumulator;
  }
  const tasks = new Map<string, Task>();
  const taskOf = (summary: FormulaCallNode): Task => {
    const key = printFormula(summary);
    let task = tasks.get(key);
    if (task === undefined) {
      const { fn } = summary;
      const read = readerOf(summary);
      task = { read, fn, targets: [], whole: accumulator(fn), rest: accumulator(fn) };
      tasks.set(key, task);
    }
    return task;
  };
  const target = (summary: FormulaCallNode, { groupOf, count }: GroupIndex) => {
    const task = taskOf(summary);
    const into = Array.from({ length: count }, () => accumulator(summary.fn));
    task.targets.push({ groupOf, into });
    return { task, into };
  };
  const summaries = places.map(({ grouping, index }) =>
    index === null ? [] : grouping.summaries.map((summary) => target(summary, index)),
  );
  const alerts = counts.map(({ summary }) => target(summary, own));

  const everyTask = [...tasks.values()];
  rows.forEach((row, position) => {
    for (const { read, targets, whole: all } of everyTask) {
      const found = read(row);
      if (found === null) continue;
      for (const { groupOf, into } of targets) into[groupOf[position] ?? 0]?.add(found.value);
      all.add(found.value);
    }
  });

  /** El grupo de cada agrupación donde cae un grupo de la respuesta: el de cualquiera de sus filas. */
  const first = new Int32Array(own.count).fill(-1);
  for (let position = rows.length - 1; position >= 0; position -= 1) {
    first[own.groupOf[position] ?? 0] = position;
  }
  const groupIn = (at: number, group: number): number => {
    const position = first[group] ?? -1;
    return position < 0 ? 0 : (places[at]?.index?.groupOf[position] ?? 0);
  };

  // Las medidas de la forma en las otras agrupaciones: con las filas de cada grupo, y solo si se piden.
  const members = new Map<number, number[][]>();
  const membersOf = (at: number, group: number): readonly number[] => {
    let lists = members.get(at);
    if (lists === undefined) {
      const index = places[at]?.index ?? undefined;
      lists = Array.from({ length: index?.count ?? 0 }, () => []);
      for (const [position, row] of rows.entries()) {
        lists[index?.groupOf[position] ?? 0]?.push(row);
      }
      members.set(at, lists);
    }
    return lists[group] ?? [];
  };
  const measured = new Map<string, FormulaValue>();
  const measureIn = (name: string, key: string, list: () => readonly number[]): FormulaValue => {
    const id = JSON.stringify([name, key]);
    const known = measured.get(id);
    if (known !== undefined) return known;
    const value = input.measure(name, list());
    measured.set(id, value);
    return value;
  };

  const partOf = (at: number, summary: number) => {
    const grouping = plan.groupings[at];
    const node = grouping?.summaries[summary];
    const measure = grouping?.measures[summary - (grouping?.summaries.length ?? 0)];
    return { node, measure };
  };
  /** Leer una agrupación que estas filas no cuentan es un error de quien llama, nunca un vacío. */
  const scoped =
    (read: FormulaSummaryReader): FormulaSummaryReader =>
    (at, summary) => {
      if (!inScope(at)) throw new AppError("internal", "These rows do not count that grouping");
      return read(at, summary);
    };
  const all: FormulaSummaryReader = scoped((at, summary) => {
    const { node, measure } = partOf(at, summary);
    if (node !== undefined) return taskOf(node).whole.total();
    return measure === undefined ? null : measureIn(measure.name, "all", () => rows);
  });
  /** Un total del grupo `place` de la agrupación `at`. */
  const readIn = (at: number, place: number, summary: number): FormulaValue => {
    if (!inScope(at)) throw new AppError("internal", "These rows do not count that grouping");
    const { node, measure } = partOf(at, summary);
    if (node !== undefined) return summaries[at]?.[summary]?.into[place]?.total() ?? null;
    if (measure === undefined) return null;
    if (at === ownAt) return input.ownMeasure(measure.name, place);
    return measureIn(measure.name, `${at}/${place}`, () => membersOf(at, place));
  };
  return {
    all,
    inGrouping: (grouping, place) => (at, summary) => {
      if (at !== grouping) throw new AppError("internal", "That total is of another grouping");
      return readIn(at, place, summary);
    },
    none: scoped((at, summary) => {
      const { node, measure } = partOf(at, summary);
      if (node !== undefined) return accumulator(node.fn).total();
      return measure === undefined ? null : input.measure(measure.name, []);
    }),
    group: (group) => (at, summary) =>
      readIn(at, at === ownAt ? group : groupIn(at, group), summary),
    // Un `TOTAL` no deja fuera lo ya contado: en la fila del resto, sin ningún corte que conservar, es el de todo.
    rest: (at, summary) => {
      if (!inScope(at)) throw new AppError("internal", "These rows do not count that grouping");
      if (at !== ownAt) return all(at, summary);
      const { node, measure } = partOf(at, summary);
      if (node !== undefined) return taskOf(node).rest.total();
      return measure === undefined ? null : input.ownMeasure(measure.name, "rest");
    },
    counted: (count, group) => {
      const alert = alerts[count];
      const from = group === "rest" ? alert?.task.rest : alert?.into[group];
      return countOf(from?.total() ?? null);
    },
    addRest: (excluded) => {
      const outside = new Set(excluded);
      for (const task of everyTask) task.rest = accumulator(task.fn);
      rows.forEach((row, position) => {
        if (!outside.has(own.groupOf[position] ?? 0)) return;
        for (const task of everyTask) {
          const found = task.read(row);
          if (found !== null) task.rest.add(found.value);
        }
      });
    },
  };
}

// ── Los resúmenes que ya hizo la fuente ────────────────────────────────────────────────

/** Un total que pide el plan: un resumen (también los que solo sirven para avisar) o una medida. */
export type FormulaLeaf =
  | {
      readonly kind: "summary";
      /** La agrupación del plan. Los avisos van en la de la forma. */
      readonly grouping: number;
      readonly node: FormulaCallNode;
      readonly type: FormulaType;
    }
  | { readonly kind: "measure"; readonly grouping: number; readonly name: string };

/** Cuántas columnas ocupa: un promedio, su suma y su cuenta. */
export const leafWidth = (leaf: FormulaLeaf): number =>
  leaf.kind === "summary" && leaf.node.fn === "average" ? 2 : 1;

/** Los totales del plan en un orden fijo: el que comparten quien los pide a la fuente y quien los lee. */
export function leavesOf({ plan, counts, own, kinds }: FormulaFields): readonly FormulaLeaf[] {
  const summary = (grouping: number, node: FormulaCallNode): FormulaLeaf => {
    const type = kinds.get(node)?.type;
    if (type === undefined) throw new AppError("internal", "The formula was not checked");
    return { kind: "summary", grouping, node, type };
  };
  return [
    ...plan.groupings.flatMap(({ summaries, measures }, at) => [
      ...summaries.map((node) => summary(at, node)),
      ...measures.map(({ name }): FormulaLeaf => ({ kind: "measure", grouping: at, name })),
    ]),
    ...counts.map(({ summary: node }) => summary(own, node)),
  ];
}

/** Lo que calculó la fuente para las fórmulas de un resultado que no cabe. */
export interface GivenFormulas {
  /** Las columnas del dataset, que las filas entregadas ya no traen, y las medidas de la forma pedida. */
  readonly columns: readonly ResultColumn[];
  readonly measures: readonly PageMeasure[];
  /** Dónde empiezan, en cada fila entregada, sus totales: en el orden de `leavesOf`. */
  readonly at: number;
  /** Los mismos totales, sobre todas las filas que pasaron el filtro. */
  readonly all?: readonly CommonValue[] | undefined;
  /** Y los de la fila del resto. */
  readonly rest?: readonly CommonValue[] | undefined;
}

/** Los totales, de lo que ya calculó la fuente. `cell`: una columna de la fila de un grupo. */
export function givenTotals(
  prepared: FormulaFields,
  given: GivenFormulas,
  cell: (group: number, at: number) => CommonValue,
  measureType: (name: string) => CommonType,
): FormulaTotals {
  const places = new Map<string, { readonly at: number; readonly leaf: FormulaLeaf }>();
  const counted: number[] = [];
  const taken = prepared.plan.groupings.map(() => 0);
  const inPlan = prepared.plan.groupings.reduce(
    (sum, one) => sum + one.summaries.length + one.measures.length,
    0,
  );
  let at = 0;
  leavesOf(prepared).forEach((leaf, index) => {
    if (index < inPlan) {
      const place = taken[leaf.grouping] ?? 0;
      places.set(`${leaf.grouping}/${place}`, { at, leaf });
      taken[leaf.grouping] = place + 1;
    } else counted.push(at);
    at += leafWidth(leaf);
  });
  const reader =
    (value: (at: number) => CommonValue): FormulaSummaryReader =>
    (grouping, summary) => {
      const place = places.get(`${grouping}/${summary}`);
      if (place === undefined) throw new AppError("internal", "The formula is not in this plan");
      const { leaf } = place;
      const first = value(place.at);
      if (leaf.kind === "measure") return readValue(first, measureType(leaf.name));
      const read = readValue(first, leaf.type);
      return leafWidth(leaf) === 2 ? averageOf(read, Number(value(place.at + 1) ?? 0)) : read;
    };
  const listed = (values: readonly CommonValue[] | undefined) => (index: number) => {
    // Sin este aviso, un total que nadie pidió se vería como un vacío.
    if (values === undefined) throw new AppError("internal", "Nobody asked the source this total");
    return values[index] ?? null;
  };
  const ofGroup = (group: number) => (index: number) => cell(group, given.at + index);
  return {
    group: (group) => reader(ofGroup(group)),
    all: reader(listed(given.all)),
    rest: reader(listed(given.rest)),
    counted: (count, group) => {
      const index = counted[count] ?? 0;
      return Number((group === "rest" ? listed(given.rest) : ofGroup(group))(index) ?? 0);
    },
  };
}

/** Un conteo, como número. */
export const countOf = (value: FormulaValue): number =>
  value !== null && typeof value === "object" ? Number(value.n / value.d) : 0;

/** Empieza a llenar la columna de una fórmula entre totales. */
export function startField(
  prepared: FormulaFields,
  { formula, flag }: FormulaField,
): (read: FormulaSummaryReader) => FormulaCell {
  const { plan, cuts, kinds, settings, variable } = prepared;
  return startFormulaCells({ formula, flag, plan, cuts, kinds, settings, variable });
}

/** Lo calculado, como viaja. Un número que no cabe es un error con su razón, nunca otro número. */
export function cellOfFormula(value: FormulaValue, type: FormulaType): CommonValue {
  return writeValue(value, type);
}

// ── Avisos ─────────────────────────────────────────────────────────────────────────────

/** Lo que la respuesta dice de sus fórmulas (ADR 0228, punto 5). */
export type ShapeNotice =
  /** A la cuenta le faltaba una parte y otra no: por fila (`rows`) o entre totales (`groups`). */
  | {
      readonly code: "empty_operands";
      readonly field: string;
      readonly of: "rows";
      readonly count: number;
      /** Las columnas que venían vacías. */
      readonly columns: readonly string[];
    }
  | {
      readonly code: "empty_operands";
      readonly field: string;
      readonly of: "groups";
      readonly count: number;
    }
  /** La fórmula usa una variable de la página que no tiene nada elegido. */
  | { readonly code: "empty_variable"; readonly field: string; readonly variable: string }
  /** Mira el período con que se compara y el widget no se compara con ninguno: llega vacía (ADR 0283). */
  | { readonly code: "comparison_required"; readonly field: string };
