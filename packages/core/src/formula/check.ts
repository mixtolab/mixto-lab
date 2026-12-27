/**
 * La revisión de una fórmula (ADR 0228, punto 2): que lo nombrado exista, que los tipos calcen y
 * que no se mezclen niveles, monedas ni unidades. Devuelve todos los problemas, cada uno con la ruta del nodo que falla,
 * o el tipo y el nivel de cada nodo.
 *
 * Una fórmula guardada se revisa otra vez al usarla: una columna pudo desaparecer desde entonces.
 */
import type { Magnitude } from "../format";
import {
  type ArgumentRule,
  FORMULA_FUNCTIONS,
  type FormulaFunction,
  type FormulaLevel,
  type FormulaType,
} from "./catalog";
import { FORMULA_PERIODS } from "./dates";
import {
  type FormulaMagnitude,
  joinsMagnitudes,
  magnitudeOfCall,
  simpleMagnitude,
} from "./magnitudes";
import {
  type FormulaCallNode,
  type FormulaNode,
  type FormulaPath,
  type FormulaProblem,
  type FormulaProblemReason,
  formulaProblem,
} from "./nodes";

/**
 * Lo que existe donde vive la fórmula. `null` si no está.
 *
 * `magnitude` es en qué está la cifra (`magnitudeOf`): su moneda o su unidad, o `null` si no lo dice. Es
 * obligatorio a propósito: a quien revisa una fórmula no se le puede olvidar decirlo, porque entonces
 * dólares y pesos se sumarían sin aviso. La de una medida es la que entregó la revisión de su fórmula,
 * entera: con solo la que se muestra, «clientes por dólar» se juntaría con «clientes por euro».
 */
export interface FormulaScope {
  readonly column: (
    name: string,
    table: string | undefined,
  ) =>
    | {
        readonly type: FormulaType;
        readonly magnitude: Magnitude | null;
        /** Es un monto cuya moneda dice otra columna, fila por fila. */
        readonly varies?: boolean;
      }
    | "ambiguous"
    | null;
  readonly measure: (name: string) => {
    readonly type: FormulaType;
    readonly level: "total" | "result";
    readonly magnitude: FormulaMagnitude | null;
  } | null;
  readonly table: (name: string) => boolean;
  readonly variable: (name: string) => { readonly type: FormulaType } | null;
  /** En qué queda el total de un resumen, si se convierte. Sin esto, en lo mismo que sus filas. */
  readonly total?: (magnitude: FormulaMagnitude | null) => FormulaMagnitude | null;
}

export interface FormulaKind {
  readonly type: FormulaType;
  readonly level: FormulaLevel;
  /** En qué está el resultado. `null` si no se sabe o no lleva. Para mostrarlo: `shownMagnitude`. */
  readonly magnitude: FormulaMagnitude | null;
}
export type CheckedFormula =
  | ({ readonly ok: true; readonly kinds: ReadonlyMap<FormulaNode, FormulaKind> } & FormulaKind)
  | { readonly ok: false; readonly problems: readonly FormulaProblem[] };

/** Los decimales que admite `ROUND`: negativos para decenas, centenas y miles. */
export const FORMULA_MAX_PLACES = 12;

const NUMBERS: readonly FormulaType[] = ["integer", "decimal", "float"];
const isNumber = (type: FormulaType) => NUMBERS.includes(type);
const ORDERED: readonly FormulaType[] = [...NUMBERS, "date", "datetime", "time"];
const COMPARABLE: readonly FormulaType[] = [...ORDERED, "text", "boolean"];

/** El tipo que junta a dos, o `null`. Los números se mezclan; nada más se convierte solo. */
function joined(a: FormulaType, b: FormulaType): FormulaType | null {
  if (a === b) return a;
  if (!isNumber(a) || !isNumber(b)) return null;
  return a === "float" || b === "float" ? "float" : "decimal";
}

/** Un entero escrito, con o sin signo menos. */
function writtenInteger(node: FormulaNode): number | null {
  if (node.kind === "value" && node.type === "integer") return Number(node.value);
  if (node.kind !== "call" || node.fn !== "negate" || node.args.length !== 1) return null;
  const [inside] = node.args;
  return inside?.kind === "value" && inside.type === "integer" ? -Number(inside.value) : null;
}

/** El cero es cero en toda moneda: es el único número que se compara con un monto de cualquiera. */
function isZero(node: FormulaNode): boolean {
  if (node.kind === "value") return node.type !== "text" && /^[0.]+$/.test(String(node.value));
  const [inside] = node.kind === "call" && node.fn === "negate" ? node.args : [];
  return inside !== undefined && isZero(inside);
}

const UNKNOWN: FormulaKind = { type: "json", level: "value", magnitude: null };

/** Dónde está un nombre: dentro de un resumen, en un corte de `TOTAL` o fuera de los dos. */
type Place = "outside" | "summary" | "cut";

class Checker {
  readonly problems: FormulaProblem[] = [];
  readonly kinds = new Map<FormulaNode, FormulaKind>();
  constructor(private readonly scope: FormulaScope) {}

  private fail(
    path: FormulaPath,
    reason: FormulaProblemReason,
    params: FormulaProblem["params"] = {},
  ): null {
    this.problems.push(formulaProblem(path, reason, params));
    return null;
  }

  /** `null` si falla: quien lo usa no suma otro problema por la misma causa. */
  visit(node: FormulaNode, path: FormulaPath, place: Place): FormulaKind | null {
    const kind = this.kindOf(node, path, place);
    if (kind) this.kinds.set(node, kind);
    return kind;
  }

  private kindOf(node: FormulaNode, path: FormulaPath, place: Place): FormulaKind | null {
    switch (node.kind) {
      case "value":
        return { type: node.type, level: "value", magnitude: null };
      case "column": {
        const found = this.scope.column(node.name, node.table);
        const shadow = node.table === undefined && this.scope.measure(node.name) !== null;
        if (found === null && shadow && place === "summary") {
          return this.fail(path, "nested_summary", { name: node.name });
        }
        // Fuera de un resumen, ese nombre se escribe y se lee como la medida.
        if (found === "ambiguous" || (shadow && place === "outside")) {
          return this.fail(path, "ambiguous_field", { name: node.name });
        }
        return found
          ? {
              type: found.type,
              level: "row",
              magnitude: simpleMagnitude(found.magnitude, found.varies),
            }
          : this.fail(path, "unknown_name", { name: node.name, table: node.table ?? null });
      }
      case "measure": {
        const found = this.scope.measure(node.name);
        if (!found) return this.fail(path, "unknown_name", { name: node.name, table: null });
        // Una medida ya resume: no va dentro de otro resumen.
        if (place === "summary") return this.fail(path, "nested_summary", { name: node.name });
        return { type: found.type, level: found.level, magnitude: found.magnitude };
      }
      case "variable": {
        const found = this.scope.variable(node.name);
        return found
          ? { type: found.type, level: "value", magnitude: null }
          : this.fail(path, "unknown_name", { name: node.name, table: null });
      }
      case "table":
        return this.fail(path, "wrong_type", { expected: "value", actual: "table" });
      case "call": {
        const fn = FORMULA_FUNCTIONS.get(node.fn);
        if (!fn) return this.fail(path, "unknown_function", { name: node.fn });
        return this.call(fn, node, path, place);
      }
    }
  }

  private call(
    fn: FormulaFunction,
    node: FormulaCallNode,
    path: FormulaPath,
    place: Place,
  ): FormulaKind | null {
    const rules = this.rulesOf(fn, node);
    if (rules === null) {
      return this.fail(path, "wrong_arguments", {
        name: fn.text,
        minimum: fn.minimum,
        maximum: fn.rest ? null : fn.args.length,
      });
    }
    if (place === "summary" && fn.use !== "scalar") {
      return this.fail(path, "nested_summary", { name: fn.text });
    }
    const inner: Place = fn.use === "summary" ? "summary" : place;
    let shared: FormulaType | null = null;
    let level: FormulaLevel = "value";
    let failed = false;
    const magnitudes: (FormulaMagnitude | null)[] = node.args.map(() => null);
    /** Los números que no salen de los datos: valen lo mismo en todas las filas. */
    const fixed: number[] = [];
    node.args.forEach((arg, i) => {
      const rule = rules[i] ?? "any";
      const at = [...path, i];
      const kind = this.argument(arg, rule, at, inner);
      if (kind === null) {
        failed = true;
        return;
      }
      if (rule === "table" || rule === "cut") return;
      magnitudes[i] = kind.magnitude;
      if (kind.level === "value" && isNumber(kind.type) && !isZero(arg)) fixed.push(i);
      const next = this.levels(level, kind.level, at);
      if (next === null) failed = true;
      else level = next;
      // Lo que se junta: ramas de un `IF`, lados de una comparación, números de una cuenta.
      if (rule !== "same" && rule !== "ordered" && rule !== "number" && rule !== "any") return;
      const type: FormulaType | null = shared === null ? kind.type : joined(shared, kind.type);
      if (type === null) {
        this.fail(at, "wrong_type", { expected: shared, actual: kind.type });
        failed = true;
      } else shared = type;
    });
    if (failed) return null;
    const measured = magnitudeOfCall(fn.id, magnitudes);
    if (!measured.ok) {
      return this.fail([...path, measured.at], "mixed_units", {
        name: fn.text,
        expected: measured.with.of?.name ?? null,
        expectedPer: measured.with.per?.name ?? null,
        actual: measured.found.of?.name ?? null,
        actualPer: measured.found.per?.name ?? null,
      });
    }
    const varying = joinsMagnitudes(fn.id) ? magnitudes.find((one) => one?.varies) : undefined;
    const [number] = fixed;
    if (varying && number !== undefined) {
      return this.fail([...path, number], "mixed_units", {
        name: fn.text,
        expected: varying.of?.name ?? null,
        expectedPer: varying.per?.name ?? null,
        actual: null,
        actualPer: null,
      });
    }
    const kind = this.result(fn, path, shared, level);
    const { total } = this.scope;
    const magnitude =
      fn.use === "summary" && total ? total(measured.magnitude) : measured.magnitude;
    return kind && { ...kind, magnitude };
  }

  /** La regla de cada argumento, o `null` si no calza cuántos son. */
  private rulesOf(fn: FormulaFunction, node: FormulaCallNode): readonly ArgumentRule[] | null {
    const count = node.args.length;
    // En un dataset no se nombra la tabla: `COUNTROWS()` o `COUNTROWS(condición)`.
    if (fn.args[0] === "table" && node.args[0]?.kind !== "table") {
      return count < fn.args.length ? fn.args.slice(1) : null;
    }
    if (count < fn.minimum || (!fn.rest && count > fn.args.length)) return null;
    // Lo que sobra al final de un `CASE` es el valor si nada se cumple.
    const rules: ArgumentRule[] = [...fn.args];
    while (fn.rest && rules.length < count) rules.push(...fn.rest);
    if (fn.id === "case" && count % 2 === 1) rules[count - 1] = "same";
    return rules;
  }

  private levels(a: FormulaLevel, b: FormulaLevel, path: FormulaPath): FormulaLevel | null {
    if (a === "value" || a === b) return b;
    if (b === "value") return a;
    if (a === "row" || b === "row") return this.fail(path, "mixed_levels", { levels: [a, b] });
    return "result";
  }

  private argument(
    node: FormulaNode,
    rule: ArgumentRule,
    path: FormulaPath,
    place: Place,
  ): FormulaKind | null {
    if (rule === "table") {
      if (node.kind !== "table") {
        return this.fail(path, "wrong_type", { expected: "table", actual: node.kind });
      }
      return this.scope.table(node.name)
        ? UNKNOWN
        : this.fail(path, "unknown_name", { name: node.name, table: null });
    }
    if (rule === "cut" && node.kind !== "column") {
      return this.fail(path, "wrong_type", { expected: "column", actual: node.kind });
    }
    const kind = this.visit(node, path, rule === "cut" ? "cut" : place);
    if (kind === null) return null;
    if (rule === "places") {
      const places = writtenInteger(node);
      if (places === null) return this.fail(path, "not_constant");
      if (Math.abs(places) > FORMULA_MAX_PLACES) {
        return this.fail(path, "not_allowed", {
          allowed: [-FORMULA_MAX_PLACES, FORMULA_MAX_PLACES],
        });
      }
      return kind;
    }
    if (rule === "period") {
      if (node.kind !== "value") return this.fail(path, "not_constant");
      const known = FORMULA_PERIODS.some((period) => period === node.value);
      return known ? kind : this.fail(path, "not_allowed", { allowed: FORMULA_PERIODS });
    }
    const expected: Partial<Record<ArgumentRule, readonly FormulaType[]>> = {
      number: NUMBERS,
      text: ["text"],
      boolean: ["boolean"],
      day: ["date", "datetime"],
      datetime: ["datetime"],
      same: COMPARABLE,
      ordered: ORDERED,
    };
    const allowed = expected[rule];
    if (allowed && !allowed.includes(kind.type)) {
      return this.fail(path, "wrong_type", { expected: allowed, actual: kind.type });
    }
    return kind;
  }

  private result(
    fn: FormulaFunction,
    path: FormulaPath,
    shared: FormulaType | null,
    level: FormulaLevel,
  ): Omit<FormulaKind, "magnitude"> | null {
    let type: FormulaType;
    if (fn.result === "same" || fn.result === "sum") type = shared ?? "integer";
    else if (fn.result === "average") type = shared === "float" ? "float" : "decimal";
    else type = fn.result;
    if (fn.use === "summary") {
      // Sumar un valor fijo no dice de qué tabla son las filas.
      if (level !== "row" && fn.id !== "countrows") {
        return this.fail(path, "wrong_level", { expected: "row", actual: level });
      }
      return { type, level: "total" };
    }
    if (fn.use === "context") {
      // Acumular un acumulado, o una participación, es sumar lo que ya tiene cada fila.
      if (level !== "total" && !(fn.id === "running" && level === "result")) {
        return this.fail(path, "wrong_level", { expected: "total", actual: level });
      }
      return { type, level: "result" };
    }
    return { type, level };
  }
}

export function checkFormula(formula: FormulaNode, scope: FormulaScope): CheckedFormula {
  const checker = new Checker(scope);
  const kind = checker.visit(formula, [], "outside");
  if (kind === null || checker.problems.length > 0) {
    return { ok: false, problems: checker.problems };
  }
  return { ok: true, kinds: checker.kinds, ...kind };
}
