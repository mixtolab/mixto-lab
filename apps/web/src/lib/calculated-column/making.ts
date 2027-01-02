/**
 * A calculated column while it is being made or changed (ADR 0520): the sentence that is completed, the place the next
 * touch fills, and the last column that could be worked out, which is what stays in sight while the next one is not.
 */
import {
  type DatasetColumn,
  type DatasetColumnType,
  formatFitsType,
  plainColumn,
} from "@mixto/core";
import { closestNames } from "@mixto/core/close-names";
import {
  calculatedType,
  checkColumnFormula,
  type FormulaNode,
  shownMagnitude,
  withCalculatedFrom,
} from "@mixto/core/formula";
import {
  type FormulaTextProblem,
  piecesOf,
  problemOf,
  WRITTEN_FUNCTIONS,
} from "@/lib/formula-editor/assist";
import { type TableWords, tableWords } from "@/lib/formula-editor/words";
import { nameFor } from "@/lib/model-editor/document";
import {
  emptyRecipe,
  formulaOf,
  inSlot,
  nextSlot,
  type Operand,
  placed,
  proposedLimits,
  type Recipe,
  type RecipeKind,
  ratioOf,
  recipeOf,
  type Slot,
  servesIn,
  slotsOf,
} from "./recipe";

/** What a new column goes by until it is added: nobody can write it. */
export const NEW_COLUMN = "\u0000";

type Look = Pick<DatasetColumn, "role" | "format" | "decimals" | "currency" | "unit" | "dateUnit">;

export interface Making {
  /** The column that is being changed; `null`: it is a new one. */
  readonly of: string | null;
  /** `null`: how it is going to be made has not been said. */
  readonly recipe: Recipe | null;
  /** The place that the next touch fills. */
  readonly slot: Slot | null;
  /** The one that was filled last: whoever touches another column changes their mind. */
  readonly last: Slot | null;
  /** What was typed as its name. */
  readonly label: string;
  /** The last one that could be worked out. */
  readonly column: DatasetColumn | null;
  /** How that one is seen and what it is for, if nobody says otherwise. */
  readonly usual: Look | null;
}

/** The table it is made in. */
export interface MakingTable {
  /** Those that are seen, without the one that is being added. */
  readonly columns: readonly DatasetColumn[];
  /** The currency of the workspace. */
  readonly currency: string | null;
  readonly numbersOf: (column: string) => readonly number[];
  /** What the bands are called to begin with, the last one for the rest. */
  readonly bands: readonly string[];
}

/** The functions that say something of a single row: those that summarize many go in a measure. */
export const ROW_FUNCTIONS = WRITTEN_FUNCTIONS.filter((fn) => fn.use === "scalar");
export const OTHER_FUNCTIONS: readonly string[] = WRITTEN_FUNCTIONS.flatMap((fn) =>
  fn.use === "scalar" ? [] : [fn.id],
);

// ── What it can name ───────────────────────────────────────────────────────────────────

/** The columns it can be made with: not itself, nor what comes out of it, nor two that are called the same. */
export function usableColumns(
  { of }: Pick<Making, "of">,
  columns: readonly DatasetColumn[],
): readonly DatasetColumn[] {
  const closed = of === null ? new Set<string>() : withCalculatedFrom([of], columns);
  const times = new Map<string, number>();
  for (const { name } of columns) times.set(name, (times.get(name) ?? 0) + 1);
  return columns.filter(({ name }) => name !== "" && !closed.has(name) && times.get(name) === 1);
}

const isNumber = (type: DatasetColumnType) => ["integer", "decimal", "float"].includes(type);

/** Two numbers of this table, for an example that is of it. */
export const exampleColumns = (columns: readonly DatasetColumn[]): readonly DatasetColumn[] =>
  columns.filter(({ type }) => isNumber(type)).slice(0, 2);

// ── What is wrong ──────────────────────────────────────────────────────────────────────

export interface MakingProblem extends FormulaTextProblem {
  /** What is missing goes at the end: it is not wrong, it is still being written. */
  readonly unfinished: boolean;
  /** What was surely meant, to put it in its place. */
  readonly fix: { readonly from: number; readonly to: number; readonly insert: string } | null;
}

export interface MakingReading {
  readonly formula: FormulaNode | null;
  readonly problem: MakingProblem | null;
}

const checkIn =
  ({ of }: Pick<Making, "of">, { columns, currency }: MakingTable) =>
  (formula: FormulaNode) => {
    const checked = checkColumnFormula(columns, { name: of ?? NEW_COLUMN, formula }, currency);
    return checked.ok ? [] : checked.problems;
  };
/** What is looked at in the formula of this column, for whoever shows where it goes wrong. */
export const makingCheck = checkIn;

function fixOf(
  text: string,
  { reason, params, from, to }: FormulaTextProblem,
  words: TableWords,
): MakingProblem["fix"] {
  const wanted = params.name;
  if (typeof wanted !== "string") return null;
  const column = (label: string | undefined) => words.names.find((one) => one.label === label);
  const labels = words.names.map(({ label }) => label);
  if (reason === "unknown_name") {
    const found = column(closestNames(wanted, labels)[0]);
    return found === undefined ? null : { from, to, insert: found.insert };
  }
  if (reason !== "unknown_function") return null;
  const word = piecesOf(text).find((one) => one.from === from);
  if (word === undefined) return null;
  const place = { from, to: word.to };
  // A column without its brackets is the most common one.
  const close = closestNames(wanted, labels);
  const same = column(close[0]);
  const followed = text.slice(word.to).trimStart().startsWith("(");
  if (same !== undefined && !followed) return { ...place, insert: same.insert };
  const functions = ROW_FUNCTIONS.map((fn) => fn.text);
  const [fn] = closestNames(wanted, functions);
  return fn === undefined ? null : { ...place, insert: followed ? fn : `${fn}(` };
}

/** What its sentence says now: its formula, or why there is none. */
export function readMaking(making: Making, table: MakingTable): MakingReading {
  const { recipe } = making;
  const none: MakingReading = { formula: null, problem: null };
  if (recipe === null) return none;
  const check = checkIn(making, table);
  if (recipe.kind === "formula") {
    const words = tableWords(usableColumns(making, table.columns));
    const { text } = recipe;
    if (text.trim() === "") return none;
    const found = problemOf(text, words.read, check);
    if (found === null) {
      const parsed = words.read(text);
      return parsed.ok ? { formula: parsed.formula, problem: null } : none;
    }
    const unfinished = found.from > 0 && found.from >= text.trimEnd().length;
    return {
      formula: null,
      problem: { ...found, unfinished, fix: unfinished ? null : fixOf(text, found, words) },
    };
  }
  const formula = formulaOf(recipe, table.columns);
  if (formula === null) return none;
  const [wrong] = check(formula);
  if (wrong === undefined) return { formula, problem: null };
  const { reason, params } = wrong;
  return {
    formula: null,
    problem: { reason, params, from: 0, to: 0, unfinished: false, fix: null },
  };
}

// ── What comes out ─────────────────────────────────────────────────────────────────────

const PARTS = ["weekday", "day", "month", "quarter", "year", "hour"];

/** How a column with this formula is seen, and what it is for, if nobody says otherwise. */
function usualLook(
  recipe: Recipe | null,
  formula: FormulaNode,
  { columns, currency }: MakingTable,
): { readonly type: DatasetColumnType; readonly look: Look } | null {
  const checked = checkColumnFormula(columns, { name: NEW_COLUMN, formula }, currency);
  if (!checked.ok) return null;
  const type = calculatedType(checked.type);
  const plain = plainColumn("", type);
  const look: Look = {
    role: plain.role,
    format: null,
    decimals: null,
    currency: null,
    unit: null,
  };
  // What only had its empty ones filled is still the same thing.
  const same =
    formula.kind === "call" && formula.fn === "ifempty" && formula.args[0]?.kind === "column"
      ? formula.args[0].name
      : null;
  const from = columns.find(({ name }) => name === same);
  if (from !== undefined && (from.type === type || isNumber(type))) {
    const { role, format, decimals, currency: own, unit, dateUnit } = from;
    return {
      type,
      look: { role, format, decimals, currency: own, unit, ...(dateUnit ? { dateUnit } : {}) },
    };
  }
  // A month or a ratio of each row is not added up: rows are told apart by it.
  const apart =
    ratioOf(formula) !== null || (formula.kind === "call" && PARTS.includes(formula.fn));
  const role = apart ? "dimension" : look.role;
  if (recipe?.kind === "math" && recipe.op === "share") {
    return { type, look: { ...look, role, format: "percent" } };
  }
  const magnitude = isNumber(type) ? shownMagnitude(checked.magnitude) : null;
  if (magnitude?.kind === "currency") {
    const own = magnitude.name === currency ? null : magnitude.name;
    return { type, look: { ...look, role, format: "currency", currency: own } };
  }
  if (magnitude?.kind === "unit") {
    return { type, look: { ...look, role, format: "number", unit: magnitude.name } };
  }
  return { type, look: { ...look, role } };
}

/** What was chosen stays, and what nobody chose follows the formula. */
function lookAfter(column: DatasetColumn, before: Look | null, next: Look): Look {
  const shape = (look: Look) =>
    JSON.stringify([look.format, look.decimals, look.currency, look.unit]);
  const { dateUnit, ...rest } = column;
  const role = before === null || column.role !== before.role ? column.role : next.role;
  const chosen = before === null || shape(column) !== shape(before);
  const { format, decimals, currency, unit } = chosen ? rest : next;
  const day = dateUnit ?? next.dateUnit;
  return { role, format, decimals, currency, unit, ...(day ? { dateUnit: day } : {}) };
}

/** With what its sentence gives now: the column it is, or the last one that could be worked out. */
function settled(making: Making, table: MakingTable): Making {
  const { formula } = readMaking(making, table);
  if (formula === null) {
    // One that is being written is worked out again in a moment; a sentence with a place left is another one.
    const goes = making.of === null && making.recipe?.kind !== "formula";
    return goes ? { ...making, column: null, usual: null } : making;
  }
  const found = usualLook(making.recipe, formula, table);
  if (found === null) return making;
  const { type, look } = found;
  const before = making.column;
  const plain = plainColumn(making.of ?? NEW_COLUMN, type);
  const kept = before === null ? look : lookAfter(before, making.usual, look);
  const fits = kept.format === null || formatFitsType(kept.format, type);
  const { dateUnit, ...shape } = fits ? kept : look;
  const isDate = type === "date" || type === "datetime";
  const column: DatasetColumn = {
    ...plain,
    label: before?.label ?? null,
    ...shape,
    ...(isDate && dateUnit ? { dateUnit } : {}),
    formula,
  };
  return { ...making, column, usual: look };
}

// ── What is done ───────────────────────────────────────────────────────────────────────

export const startNew = (): Making => ({
  of: null,
  recipe: null,
  slot: null,
  last: null,
  label: "",
  column: null,
  usual: null,
});

/** Opens one that is already there, with the sentence it was made with. */
export function startWith(column: DatasetColumn, table: MakingTable): Making {
  const { formula } = column;
  const base: Making = { ...startNew(), of: column.name, label: column.label ?? "", column };
  if (formula === undefined) return base;
  const recipe = recipeOf(formula, table.columns, column.format) ?? {
    kind: "formula" as const,
    text: tableWords(usableColumns(base, table.columns)).write(formula),
  };
  // If one it was made with is no longer there, what is touched goes in its place.
  const usable = new Set(usableColumns(base, table.columns).map((one) => one.name));
  const lost = slotsOf(recipe).find((slot) => {
    const what = inSlot(recipe, slot);
    return what?.kind === "column" && !usable.has(what.name);
  });
  const usual = usualLook(recipe, formula, table)?.look ?? null;
  return { ...base, recipe, slot: lost ?? null, usual };
}

/** Whether a column can be put where the next touch goes; `null` if no place is waiting. */
export function servesNow(
  { recipe, slot, last }: Making,
  column: { readonly name: string; readonly type: DatasetColumnType },
  usable: ReadonlySet<string>,
): boolean | null {
  if (recipe === null || (recipe.kind !== "formula" && slot === null && last === null)) return null;
  return usable.has(column.name) && servesIn(recipe, column);
}

/** With another sentence, or the same one with something changed. */
export const withRecipe = (making: Making, recipe: Recipe, table: MakingTable): Making =>
  settled({ ...making, recipe }, table);

/** Puts a column, or a number, in the place that was waiting. */
export function withOperand(making: Making, what: Operand, table: MakingTable): Making {
  const { recipe } = making;
  const slot = making.slot ?? making.last;
  if (recipe === null || slot === null) return making;
  const before = inSlot(recipe, slot);
  let next = placed(recipe, slot, what);
  const isOther = before?.kind !== "column" || what.kind !== "column" || before.name !== what.name;
  if (next.kind === "bands" && what.kind === "column" && isOther) {
    // The limits start from how that column is spread: they are changed right beside it.
    const found = proposedLimits(table.numbersOf(what.name));
    const names = next.limits.map(({ name }) => name);
    const limits = (found.length === 0 ? [null] : found).map((under, at) => ({
      under,
      name: names[at] ?? table.bands[at] ?? "",
    }));
    next = { ...next, limits, rest: next.rest || (table.bands.at(-1) ?? "") };
  }
  return settled({ ...making, recipe: next, slot: nextSlot(next), last: slot }, table);
}

/** Starts another sentence. By hand, it starts from what the one before said. */
export function withKind(making: Making, kind: RecipeKind, table: MakingTable): Making {
  const usable = usableColumns(making, table.columns);
  const before = readMaking(making, table).formula ?? making.column?.formula ?? null;
  const recipe: Recipe =
    kind === "formula" && before !== null
      ? { kind, text: tableWords(usable).write(before) }
      : emptyRecipe(kind);
  const [first = null] = slotsOf(recipe);
  // By hand nobody says any more that it is a percentage: what the sentence said it was, stays as chosen.
  const usual =
    kind === "formula" && before !== null
      ? (usualLook(null, before, table)?.look ?? null)
      : making.usual;
  const started: Making = { ...making, recipe, slot: first, last: null, usual };
  const [only, other] = usable.filter((column) => servesIn(recipe, column));
  // With a single one that serves, there is nothing to choose.
  if (only !== undefined && other === undefined && first !== null) {
    return withOperand(started, { kind: "column", name: only.name }, table);
  }
  return settled(started, table);
}

/** The columns of the table it uses now, also before it is complete. */
export function usedColumns(making: Making): ReadonlySet<string> {
  const { recipe, column } = making;
  const names = new Set<string>();
  const walk = (node: FormulaNode) => {
    if (node.kind === "column") names.add(node.name);
    if (node.kind === "call") node.args.forEach(walk);
  };
  if (recipe?.kind === "formula") {
    if (column?.formula !== undefined) walk(column.formula);
    return names;
  }
  for (const slot of recipe === null ? [] : slotsOf(recipe)) {
    const what = recipe === null ? null : inSlot(recipe, slot);
    if (what?.kind === "column") names.add(what.name);
  }
  return names;
}

/** The new column with its own name, ready to go with the others. */
export function addedColumn(
  { column }: Making,
  label: string,
  columns: readonly DatasetColumn[],
): DatasetColumn | null {
  if (column === null) return null;
  const said = label.trim();
  const name = nameFor(said, new Set(columns.map((one) => one.name)));
  return { ...column, name, label: said === "" || said === name ? null : said };
}

/** The other calculated columns that come out of this one: without it, they cannot be worked out. */
export function comingFrom(
  name: string,
  columns: readonly DatasetColumn[],
): readonly DatasetColumn[] {
  const gone = withCalculatedFrom([name], columns);
  return columns.filter((one) => one.name !== name && gone.has(one.name));
}
