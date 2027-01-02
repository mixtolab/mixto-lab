/**
 * How a calculated column is made by touching (ADR 0520): the sentence someone completes, the formula it
 * gives and the way back, so that what was made with a sentence is opened again with the same one.
 *
 * A sentence names the columns by their internal name. What people read of it belongs to the screen.
 */
import type { DatasetColumnFormat, DatasetColumnType } from "@mixto/core";
import {
  add,
  decimalValue,
  type Exact,
  exactOf,
  exactOfFloat,
  type FormulaNode,
  negate,
  round,
} from "@mixto/core/formula";

export const RECIPE_KINDS = ["math", "bands", "texts", "date", "fill", "formula"] as const;
export type RecipeKind = (typeof RECIPE_KINDS)[number];

export const MATH_OPERATORS = ["subtract", "add", "multiply", "divide", "share"] as const;
export type MathOperator = (typeof MATH_OPERATORS)[number];

export const DATE_PARTS = ["weekday", "day", "month", "quarter", "year", "hour"] as const;
export type DatePart = (typeof DATE_PARTS)[number];

/** A column of the table, or a number written there. The number is as a formula writes it: `-1.5`. */
export type Operand =
  | { readonly kind: "column"; readonly name: string }
  | { readonly kind: "number"; readonly value: string };

/** What is under a limit is called that. A limit still without a number is `null`. */
export interface Band {
  readonly under: string | null;
  readonly name: string;
}

export type Recipe =
  | {
      readonly kind: "math";
      readonly left: Operand | null;
      readonly op: MathOperator;
      readonly right: Operand | null;
    }
  | {
      readonly kind: "bands";
      readonly of: string | null;
      readonly limits: readonly Band[];
      /** What is over the last limit. */
      readonly rest: string;
    }
  | {
      readonly kind: "texts";
      readonly first: string | null;
      readonly between: string;
      readonly second: string | null;
    }
  | { readonly kind: "date"; readonly part: DatePart; readonly of: string | null }
  | { readonly kind: "fill"; readonly of: string | null; readonly with: string }
  /** Written by hand: its text names the columns as people read them. */
  | { readonly kind: "formula"; readonly text: string };

/** A place of a sentence where a column goes. */
export type Slot = "left" | "right" | "of" | "first" | "second";

/** What a sentence has to know of a column. */
export interface RecipeColumn {
  readonly name: string;
  readonly type: DatasetColumnType;
}

const NUMBERS: readonly DatasetColumnType[] = ["integer", "decimal", "float"];
const DATES: readonly DatasetColumnType[] = ["date", "datetime"];
const isNumber = (type: DatasetColumnType) => NUMBERS.includes(type);

/** How a sentence starts, with nothing in its places. */
export function emptyRecipe(kind: RecipeKind): Recipe {
  switch (kind) {
    case "math":
      return { kind, left: null, op: "subtract", right: null };
    case "bands":
      return { kind, of: null, limits: [], rest: "" };
    case "texts":
      return { kind, first: null, between: " · ", second: null };
    case "date":
      return { kind, part: "weekday", of: null };
    case "fill":
      return { kind, of: null, with: "" };
    case "formula":
      return { kind, text: "" };
  }
}

const SLOTS: Readonly<Record<RecipeKind, readonly Slot[]>> = {
  math: ["left", "right"],
  bands: ["of"],
  texts: ["first", "second"],
  date: ["of"],
  fill: ["of"],
  formula: [],
};
export const slotsOf = (recipe: Recipe): readonly Slot[] => SLOTS[recipe.kind];

/** What is in a place: a column, a number or nothing. */
export function inSlot(recipe: Recipe, slot: Slot): Operand | null {
  const column = (name: string | null): Operand | null =>
    name === null ? null : { kind: "column", name };
  if (recipe.kind === "math") return slot === "left" ? recipe.left : recipe.right;
  if (recipe.kind === "texts") return column(slot === "first" ? recipe.first : recipe.second);
  return recipe.kind === "formula" ? null : column(recipe.of);
}

/** The next place with nothing in it. */
export const nextSlot = (recipe: Recipe): Slot | null =>
  slotsOf(recipe).find((slot) => inSlot(recipe, slot) === null) ?? null;

/** Whether a column can go in the places of a sentence like this one. */
export function servesIn(recipe: Recipe, { type }: RecipeColumn): boolean {
  switch (recipe.kind) {
    case "math":
    case "bands":
      return isNumber(type);
    case "texts":
      return type === "text";
    case "date":
      return recipe.part === "hour" ? type === "datetime" : DATES.includes(type);
    case "fill":
      return isNumber(type) || type === "text" || type === "date";
    case "formula":
      return type !== "json" && type !== "binary";
  }
}

/** The parts a date has: only one with its time has an hour. */
export const partsOf = (type: DatasetColumnType | null): readonly DatePart[] =>
  type === "datetime" ? DATE_PARTS : DATE_PARTS.filter((part) => part !== "hour");

/** The sentence with that in that place. */
export function placed(recipe: Recipe, slot: Slot, what: Operand | null): Recipe {
  const name = what?.kind === "column" ? what.name : null;
  switch (recipe.kind) {
    case "math":
      return slot === "left" ? { ...recipe, left: what } : { ...recipe, right: what };
    case "texts":
      return slot === "first" ? { ...recipe, first: name } : { ...recipe, second: name };
    case "formula":
      return recipe;
    default:
      return { ...recipe, of: name };
  }
}

// ── Its formula ────────────────────────────────────────────────────────────────────────

const call = (fn: string, ...args: FormulaNode[]): FormulaNode => ({ kind: "call", fn, args });
const column = (name: string): FormulaNode => ({ kind: "column", name });
const text = (value: string): FormulaNode => ({ kind: "value", type: "text", value });

const NUMBER = /^(-?)(\d+)(\.\d+)?$/;
function number(written: string): FormulaNode | null {
  const [, minus, whole = "", decimals] = NUMBER.exec(written) ?? [];
  if (minus === undefined) return null;
  const value: FormulaNode =
    decimals === undefined
      ? { kind: "value", type: "integer", value: whole }
      : { kind: "value", type: "decimal", value: `${whole}${decimals}` };
  return minus === "" ? value : call("negate", value);
}
/** The number a part of a formula is, as it is written in a sentence. */
function numberIn(node: FormulaNode | undefined): string | null {
  if (node?.kind === "value" && (node.type === "integer" || node.type === "decimal")) {
    return node.value;
  }
  if (node?.kind !== "call" || node.fn !== "negate") return null;
  const [inside] = node.args;
  return inside?.kind === "value" && (inside.type === "integer" || inside.type === "decimal")
    ? `-${inside.value}`
    : null;
}

const operand = (what: Operand | null): FormulaNode | null =>
  what === null ? null : what.kind === "column" ? column(what.name) : number(what.value);

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** What goes where there is nothing, in the type of the column. */
function filling(written: string, type: DatasetColumnType): FormulaNode | null {
  if (isNumber(type)) return number(written);
  if (type === "text") return written === "" ? null : text(written);
  const [, year, month, day] = DAY.exec(written) ?? [];
  if (type !== "date" || year === undefined) return null;
  return call(
    "date",
    ...[year, month, day].map(
      (one): FormulaNode => ({ kind: "value", type: "integer", value: String(Number(one)) }),
    ),
  );
}
function filledWith(node: FormulaNode | undefined, type: DatasetColumnType): string | null {
  if (isNumber(type)) return numberIn(node);
  if (type === "text") return node?.kind === "value" && node.type === "text" ? node.value : null;
  if (type !== "date" || node?.kind !== "call" || node.fn !== "date") return null;
  const parts = node.args.map(numberIn);
  const [year = null, month = null, day = null] = parts;
  if (year === null || month === null || day === null) return null;
  const said = `${year.padStart(4, "0")}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  return DAY.test(said) ? said : null;
}

/** The limits with a number, each one over the one before: the rest say nothing yet. */
const standing = (limits: readonly Band[]) => {
  const out: { under: string; name: string }[] = [];
  for (const { under, name } of limits) {
    if (under === null || !NUMBER.test(under) || name === "") continue;
    const before = out.at(-1);
    if (before !== undefined && Number(under) <= Number(before.under)) continue;
    out.push({ under, name });
  }
  return out;
};

/**
 * The formula a sentence gives, or `null` while something is missing. One written by hand is read from its
 * text, with the names of the table (`FormulaWords`): it does not go through here.
 */
export function formulaOf(recipe: Recipe, columns: readonly RecipeColumn[]): FormulaNode | null {
  switch (recipe.kind) {
    case "math": {
      const [left, right] = [operand(recipe.left), operand(recipe.right)];
      if (left === null || right === null) return null;
      return call(recipe.op === "share" ? "divide" : recipe.op, left, right);
    }
    case "bands": {
      const limits = standing(recipe.limits);
      const last = limits.at(-1);
      if (recipe.of === null || last === undefined || recipe.rest === "") return null;
      const of = column(recipe.of);
      const under = (limit: string) => number(limit) ?? text("");
      return call(
        "case",
        ...limits.flatMap((band) => [call("less", of, under(band.under)), text(band.name)]),
        // Said whole, and not as what is left over: a row without a value is in no band.
        call("greater_or_equal", of, under(last.under)),
        text(recipe.rest),
      );
    }
    case "texts": {
      if (recipe.first === null || recipe.second === null) return null;
      const first = column(recipe.first);
      const before = recipe.between === "" ? first : call("concat", first, text(recipe.between));
      return call("concat", before, column(recipe.second));
    }
    case "date":
      return recipe.of === null ? null : call(recipe.part, column(recipe.of));
    case "fill": {
      const type = columns.find((one) => one.name === recipe.of)?.type;
      if (recipe.of === null || type === undefined) return null;
      const value = filling(recipe.with, type);
      return value === null ? null : call("ifempty", column(recipe.of), value);
    }
    case "formula":
      return null;
  }
}

// ── The way back ───────────────────────────────────────────────────────────────────────

const nameIn = (node: FormulaNode | undefined): string | null =>
  node?.kind === "column" && node.table === undefined ? node.name : null;
function operandIn(node: FormulaNode | undefined): Operand | null {
  const name = nameIn(node);
  if (name !== null) return { kind: "column", name };
  const value = numberIn(node);
  return value === null ? null : { kind: "number", value };
}
const textIn = (node: FormulaNode | undefined): string | null =>
  node?.kind === "value" && node.type === "text" ? node.value : null;

function bandsIn(args: readonly FormulaNode[]): Recipe | null {
  const limits: { under: string; name: string }[] = [];
  let of: string | null = null;
  for (let at = 0; at + 1 < args.length; at += 2) {
    const [asked, said] = [args[at], textIn(args[at + 1])];
    if (asked?.kind !== "call" || said === null) return null;
    const [what, limit] = [nameIn(asked.args[0]), numberIn(asked.args[1])];
    if (what === null || limit === null || (of !== null && of !== what)) return null;
    of = what;
    if (asked.fn === "less") limits.push({ under: limit, name: said });
    else if (asked.fn === "greater_or_equal" && at + 2 === args.length && limits.length > 0) {
      return limits.at(-1)?.under === limit ? { kind: "bands", of, limits, rest: said } : null;
    } else return null;
  }
  return null;
}

/** The sentence with exactly this formula, or `null` if none gives it: then it is opened by hand. */
export function recipeOf(
  formula: FormulaNode,
  columns: readonly RecipeColumn[],
  format: DatasetColumnFormat | null = null,
): Recipe | null {
  const found = readRecipe(formula, columns, format);
  // What it says has to be what is saved, down to the last part: a sentence never changes a formula on its own.
  const again = found === null ? null : formulaOf(found, columns);
  return again !== null && JSON.stringify(again) === JSON.stringify(formula) ? found : null;
}

function readRecipe(
  formula: FormulaNode,
  columns: readonly RecipeColumn[],
  format: DatasetColumnFormat | null,
): Recipe | null {
  if (formula.kind !== "call") return null;
  const { fn, args } = formula;
  const [one, other] = args;
  if (fn === "subtract" || fn === "add" || fn === "multiply" || fn === "divide") {
    const [left, right] = [operandIn(one), operandIn(other)];
    if (left === null || right === null) return null;
    return {
      kind: "math",
      left,
      op: fn === "divide" && format === "percent" ? "share" : fn,
      right,
    };
  }
  if (fn === "case") return bandsIn(args);
  if (fn === "concat") {
    const second = nameIn(other);
    if (second === null) return null;
    const first = nameIn(one);
    if (first !== null) return { kind: "texts", first, between: "", second };
    if (one?.kind !== "call" || one.fn !== "concat") return null;
    const [inside, between] = [nameIn(one.args[0]), textIn(one.args[1])];
    return inside === null || between === null
      ? null
      : { kind: "texts", first: inside, between, second };
  }
  const part = DATE_PARTS.find((candidate) => candidate === fn);
  const of = nameIn(one);
  if (part !== undefined) return of === null ? null : { kind: "date", part, of };
  if (fn !== "ifempty" || of === null) return null;
  const type = columns.find((candidate) => candidate.name === of)?.type;
  const value = type === undefined ? null : filledWith(other, type);
  return value === null ? null : { kind: "fill", of, with: value };
}

// ── What is proposed ───────────────────────────────────────────────────────────────────

/** How many digits a proposed limit keeps: one that is easy to say. */
const LIMIT_DIGITS = 2;

/**
 * Two limits that leave about a third of the values in each band, rounded to numbers that are easy to say;
 * one, if the values are so few or so repeated that two would say the same. None without values.
 */
export function proposedLimits(values: readonly number[]): string[] {
  const sorted = Float64Array.from(values.filter(Number.isFinite)).sort();
  const [low, high] = [sorted[0], sorted.at(-1)];
  if (low === undefined || high === undefined || low === high) return [];
  const at = (share: number) => sorted[Math.floor(share * sorted.length)] ?? high;
  const limits = [at(1 / 3), at(2 / 3)]
    .map(easyToSay)
    // Under a limit that is the lowest, or over one that is past the highest, there would be nobody.
    .filter((limit) => Number(limit) > low && Number(limit) <= high);
  return [...new Set(limits.length > 0 ? limits : [easyToSay((low + high) / 2)])];
}

/** A number with only its first digits. */
function easyToSay(value: number): string {
  const whole = value === 0 ? 0 : Math.floor(Math.log10(Math.abs(value)));
  return plain(round(exactOfFloat(value), LIMIT_DIGITS - 1 - whole));
}

/** One more limit, over the last one by as much as that one is over the one before. */
export function anotherLimit(limits: readonly Band[]): string | null {
  const [last, before] = [...limits].reverse().flatMap((one) => (one.under === null ? [] : [one]));
  const [top, under] = [exactOf(last?.under), exactOf(before?.under)];
  if (top === null) return null;
  const step = under === null ? (top.n < 0n ? negate(top) : top) : add(top, negate(under));
  return plain(add(top, step.n > 0n ? step : ONE));
}

const ONE: Exact = { n: 1n, d: 1n, scale: 0 };
/** As a formula writes it: without an exponent, and without zeros that say nothing. */
const plain = (value: Exact) => decimalValue(value).replace(/(?:\.0*|(\.\d*?)0+)$/, "$1");

/** What a column made this way would be called; the words are of the screen. */
export type ProposedName =
  | { readonly is: MathOperator | "texts"; readonly a: Operand; readonly b: Operand }
  | { readonly is: "bands" | "fill"; readonly a: Operand }
  | { readonly is: "date"; readonly part: DatePart };

export function proposedName(recipe: Recipe): ProposedName | null {
  if (recipe.kind === "formula") return null;
  if (recipe.kind === "date") return recipe.of === null ? null : { is: "date", part: recipe.part };
  const [a = null, b = null] = slotsOf(recipe).map((slot) => inSlot(recipe, slot));
  if (a === null) return null;
  if (recipe.kind === "bands" || recipe.kind === "fill") return { is: recipe.kind, a };
  if (b === null) return null;
  return { is: recipe.kind === "math" ? recipe.op : "texts", a, b };
}

// ── What does not add up ───────────────────────────────────────────────────────────────

const namesColumn = (node: FormulaNode): boolean =>
  node.kind === "column" || (node.kind === "call" && node.args.some(namesColumn));

/**
 * What is above and below when a formula gives a ratio of each row, or `null` if it does not. Adding those ratios
 * says nothing: the one of the total is the sum of what is above over the sum of what is below.
 */
export function ratioOf(
  formula: FormulaNode,
): { readonly above: FormulaNode; readonly below: FormulaNode } | null {
  if (formula.kind !== "call") return null;
  const [above, below] = formula.args;
  if (formula.fn === "round" && above !== undefined) return ratioOf(above);
  if (formula.fn !== "divide" || above === undefined || below === undefined) return null;
  // Over a number that is always the same, the parts do add up.
  return namesColumn(below) ? { above, below } : null;
}

/** That ratio for the total: what a measure of a model calculates. */
export function totalRatio(formula: FormulaNode): FormulaNode | null {
  const ratio = ratioOf(formula);
  return ratio && call("divide", call("sum", ratio.above), call("sum", ratio.below));
}
