/**
 * El aviso de los vacíos (ADR 0228, punto 5.3): cuándo una cuenta quedó vacía porque faltaba una de
 * sus partes y otra no, o cuándo una condición quedó sin saber.
 *
 * El aviso se escribe con el mismo lenguaje: `emptyOperands` devuelve otra fórmula, de sí o no y
 * nunca vacía. Contar las filas donde se cumple es un resumen más, que hace la fuente o el servidor.
 *
 * Una cuenta larga se mira de una vez, por sus datos: `a + b + c` avisa si falta alguno de los tres y
 * otro está. Preguntar en cada signo si lo de la izquierda quedó vacío la copiaría una vez por signo.
 */
import { FORMULA_FUNCTIONS } from "./catalog";
import type { FormulaCallNode, FormulaNode } from "./nodes";

const FALSE: FormulaNode = { kind: "value", type: "boolean", value: false };
const TRUE: FormulaNode = { kind: "value", type: "boolean", value: true };
const ZERO: FormulaNode = { kind: "value", type: "integer", value: "0" };
const call = (fn: string, ...args: FormulaNode[]): FormulaNode => ({ kind: "call", fn, args });
const isEmpty = (node: FormulaNode) => call("isempty", node);

/**
 * Las que quedan vacías si falta un argumento y solo por eso; la división, además, si divide por cero.
 * Una función que no está aquí se trata igual de bien, pero el aviso la copia entera.
 */
const EMPTY_WITH_ARGUMENT: ReadonlySet<string> = new Set([
  ...["add", "subtract", "multiply", "divide", "negate", "abs", "round", "floor", "ceiling"],
  ...["equal", "not_equal", "less", "less_or_equal", "greater", "greater_or_equal", "not"],
  ...["concat", "len", "left", "right", "mid", "trim", "upper", "lower", "replace"],
  ...["contains", "startswith"],
  ...["year", "quarter", "month", "day", "weekday", "hour", "datediff"],
]);

/** `null` es «nunca»: así no se arma lo que no hace falta. */
type Flag = FormulaNode | null;
function any(...flags: Flag[]): Flag {
  const real = flags.filter((flag) => flag !== null);
  if (real.includes(TRUE)) return TRUE;
  const [first] = real;
  return real.length > 1 ? call("or", ...real) : (first ?? null);
}
const both = (a: Flag, b: Flag): Flag =>
  a === null || b === null ? null : a === TRUE ? b : b === TRUE ? a : call("and", a, b);
function choose(condition: FormulaNode, yes: Flag, no: Flag): Flag {
  if (yes === null && no === null) return null;
  return call("if", condition, yes ?? FALSE, no ?? FALSE);
}

/** Si un divisor es cero. Uno vacío no lo es: ese dato ya se mira aparte. */
function isZero(node: FormulaNode): Flag {
  if (node.kind === "value") return /^[0.]+$/.test(String(node.value)) ? TRUE : null;
  if (node.kind === "call") {
    const [first, second] = node.args;
    if (node.fn === "multiply" && first && second) return any(isZero(first), isZero(second));
    if (["divide", "negate", "abs"].includes(node.fn) && first) return isZero(first);
  }
  return call("ifempty", call("equal", node, ZERO), FALSE);
}

interface Flags {
  /** El valor quedó vacío por faltar una parte. */
  readonly value: Flag;
  /** Se tomó un camino sin saber si la condición se cumplía: vale aunque el valor no sea vacío. */
  readonly condition: Flag;
}
const NEVER: Flags = { value: null, condition: null };

/**
 * La fórmula que dice en qué filas avisar, o `null` si nunca. `isFixed`: si un nodo vale lo mismo
 * siempre (nivel `value`); un vacío ahí no es un dato que falte.
 */
export function emptyOperands(
  formula: FormulaNode,
  isFixed: (node: FormulaNode) => boolean,
): FormulaNode | null {
  const branch = (condition: FormulaNode, yes: Flags, no: Flags): Flags => {
    const own = visit(condition);
    return {
      value: choose(condition, yes.value, no.value),
      condition: any(
        own.condition,
        isFixed(condition) ? null : isEmpty(condition),
        choose(condition, yes.condition, no.condition),
      ),
    };
  };

  const visit = (node: FormulaNode): Flags => {
    if (node.kind !== "call" || isFixed(node)) return NEVER;
    const fn = FORMULA_FUNCTIONS.get(node.fn);
    if (fn?.use === "summary") return NEVER;
    const [first, second, third] = node.args;
    if (node.fn === "change" && first) {
      // Mira dos grupos y divide por uno: avisa donde avisaría la misma cuenta escrita entera.
      const before = call("compared", first);
      return visit(call("divide", call("subtract", first, before), call("abs", before)));
    }
    if (fn?.use === "context") {
      const flags = first ? visit(first) : NEVER;
      if (fn.args[0] !== "any") return flags;
      // `TOTAL` y `COMPARED` traen el valor de otro grupo: el aviso también es el de ese grupo.
      const there = (flag: Flag): Flag => flag && call(node.fn, flag, ...node.args.slice(1));
      return { value: there(flags.value), condition: there(flags.condition) };
    }
    if (node.fn === "isempty" && first) return { value: null, condition: visit(first).condition };
    if (node.fn === "ifempty" && first && second) {
      const [a, b] = [visit(first), visit(second)];
      return {
        value: both(isEmpty(first), b.value),
        condition: any(a.condition, both(isEmpty(first), b.condition)),
      };
    }
    if (node.fn === "if" && first && second) {
      return branch(first, visit(second), third ? visit(third) : NEVER);
    }
    if (node.fn === "case") return cases(node.args);
    return parts(node);
  };

  const cases = (args: readonly FormulaNode[]): Flags => {
    const [condition, value] = args;
    if (condition === undefined) return NEVER;
    if (value === undefined) return visit(condition);
    return branch(condition, visit(value), cases(args.slice(2)));
  };

  /** Una cuenta: le falta algo si un dato está vacío y otro no, o si ya le faltaba a una parte. */
  const parts = (node: FormulaCallNode): Flags => {
    const data: FormulaNode[] = [];
    const zeros: Flag[] = [];
    /** `joined`: si lo que salga de aquí se junta con otro dato más arriba. */
    const collect = (args: readonly FormulaNode[], joined: boolean): void => {
      const moving = args.filter((arg) => !isFixed(arg));
      const together = joined || moving.length > 1;
      for (const arg of moving) {
        if (arg.kind !== "call" || !EMPTY_WITH_ARGUMENT.has(arg.fn)) {
          data.push(arg);
          continue;
        }
        const divisor = arg.fn === "divide" ? arg.args[1] : undefined;
        if (together && divisor) zeros.push(isZero(divisor));
        collect(arg.args, together);
      }
    };
    collect(node.args, false);
    const inside = data.map(visit);
    const uneven =
      data.length > 1
        ? both(
            any(...data.map(isEmpty), ...zeros),
            any(...data.map((part) => call("not", isEmpty(part)))),
          )
        : null;
    const missing = any(...inside.map((flags) => flags.value), uneven);
    // `OR`, `AND` e `IN` pueden decidir aunque falte una parte: solo cuenta si no decidieron.
    const decides = node.fn === "and" || node.fn === "or" || node.fn === "in";
    return {
      value: decides ? both(isEmpty(node), missing) : missing,
      condition: any(...inside.map((flags) => flags.condition)),
    };
  };

  if (formula.kind === "call" && FORMULA_FUNCTIONS.get(formula.fn)?.use === "summary") {
    // De un resumen: lo que resume, en las filas que su condición deja pasar.
    const condition = formula.args.find((_, i) => ruleOf(formula, i) === "boolean");
    const value = formula.args.find((_, i) => !["boolean", "table"].includes(ruleOf(formula, i)));
    const flags = value ? visit(value) : NEVER;
    const all = condition ? branch(condition, flags, NEVER) : flags;
    return any(all.value, all.condition);
  }
  const flags = visit(formula);
  return any(flags.value, flags.condition);
}

/** Qué es el argumento `i` de un resumen: en un dataset, `COUNTROWS` no lleva su tabla. */
function ruleOf(node: FormulaCallNode, i: number): string {
  const rules = FORMULA_FUNCTIONS.get(node.fn)?.args ?? [];
  const skip = rules[0] === "table" && node.args[0]?.kind !== "table" ? 1 : 0;
  return rules[i + skip] ?? "any";
}
