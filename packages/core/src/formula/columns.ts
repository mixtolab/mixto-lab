/**
 * The calculated columns of a dataset (ADR 0520): what each one is calculated with once the calculated
 * ones it names are in place, what is wrong with it, and who receives it.
 *
 * It lives here, and not next to the document of a dataset, because it needs the catalog of functions:
 * who only reads that document does not load it.
 */
import type { AccessDecision } from "../data-access";
import { mergeMeasuredColumns } from "../dataset-schema";
import { type DatasetColumn, type DatasetColumnType, plainColumn } from "../datasets";
import { magnitudeOf } from "../format";
import type { FormulaType } from "./catalog";
import { type CheckedFormula, checkFormula } from "./check";
import { formulaDivides } from "./divides";
import { expandFormula } from "./expand";
import { namesIn } from "./names";
import { type FormulaNode, type FormulaProblem, formulaProblem } from "./nodes";
import { formulaStorageProblem } from "./schema";

/** A calculated column ready to be calculated. */
export interface CalculatedColumn {
  readonly name: string;
  /** Names only columns the query brings: the calculated ones are already in their place. */
  readonly formula: FormulaNode;
  /** The columns of the query it comes from, each one once. */
  readonly uses: readonly string[];
}

type Columns = readonly DatasetColumn[];
/** What is needed to know which one comes out of which. */
type Related = readonly Pick<DatasetColumn, "name" | "formula">[];

/** What a whole number is saved as: a whole calculation may not fit in the integer of a source. */
export const calculatedType = (type: FormulaType): DatasetColumnType =>
  type === "integer" ? "decimal" : type;

/** The columns the query of a dataset brings, without those that are calculated over them. */
export const queriedColumns = (columns: Columns): DatasetColumn[] =>
  columns.filter((column) => column.formula === undefined);

const formulasOf = (columns: Related): ReadonlyMap<string, FormulaNode> =>
  new Map(columns.flatMap(({ name, formula }) => (formula === undefined ? [] : [[name, formula]])));

/** Whether this dataset has some calculated column. */
export const hasCalculated = (columns: Columns): boolean =>
  columns.some((column) => column.formula !== undefined);

/** With each calculated column it names replaced by its formula. */
function expand(formulas: ReadonlyMap<string, FormulaNode>, name: string, formula: FormulaNode) {
  // The column itself goes in as a name too: that way one that names itself is a cycle from the start.
  return expandFormula({ kind: "column", name }, (node) => {
    if (node.kind !== "column") return null;
    const found = node.name === name ? formula : formulas.get(node.name);
    return found === undefined ? null : { key: node.name, name: node.name, formula: found };
  });
}

/**
 * The calculated columns of a dataset, in their order. One that cannot be worked out (a cycle that came
 * in through another door) is left out: it is never calculated.
 */
export function calculatedColumns(columns: Columns): CalculatedColumn[] {
  const formulas = formulasOf(columns);
  return [...formulas].flatMap(([name, formula]) => {
    const expanded = expand(formulas, name, formula);
    if (!expanded.ok) return [];
    return [
      { name, formula: expanded.formula, uses: expanded.names.columns.map((one) => one.name) },
    ];
  });
}

/** Whether some calculated column, or one of these, gives something else each day (`TODAY`). */
export function calculatesWithToday(columns: Columns, among?: ReadonlySet<string>): boolean {
  const asks = (node: FormulaNode): boolean =>
    node.kind === "call" && (node.fn === "today" || node.args.some(asks));
  return calculatedColumns(columns).some(
    ({ name, formula }) => (among === undefined || among.has(name)) && asks(formula),
  );
}

/** The calculated columns whose figure comes out of a division (`WidgetColumn.divided`, ADR 0261). */
export const dividingColumns = (columns: Columns): Set<string> =>
  new Set(
    calculatedColumns(columns)
      .filter(({ formula }) => formulaDivides(formula, () => false))
      .map(({ name }) => name),
  );

/** These columns and the calculated ones that come from any of them, also through another calculated one. */
export function withCalculatedFrom(names: Iterable<string>, columns: Related): Set<string> {
  const out = new Set(names);
  // By what each one names, and not by what is left with the others in their place: closing a calculated
  // column closes what comes out of it, although what it uses is open.
  let left = [...formulasOf(columns)].map(
    ([name, formula]) => [name, namesIn(formula).columns] as const,
  );
  for (let grew = out.size > 0; grew; ) {
    const still = left.filter(([name, uses]) => {
      if (!uses.some((one) => out.has(one.name))) return true;
      out.add(name);
      return false;
    });
    grew = still.length < left.length;
    left = still;
  }
  return out;
}

/**
 * The check of the formula of a column against the others of its dataset. `currency` is the one of the
 * workspace: that of an amount that does not say its own.
 */
export function checkColumnFormula(
  columns: Columns,
  { name, formula }: { readonly name: string; readonly formula: FormulaNode },
  currency: string | null,
): CheckedFormula {
  const failed = (problem: FormulaProblem) => ({ ok: false, problems: [problem] }) as const;
  const stored = formulaStorageProblem(formula);
  if (stored !== null) return failed(formulaProblem([], stored));
  const formulas = formulasOf(columns);
  const expanded = expand(formulas, name, formula);
  if (!expanded.ok) return failed(expanded.problem);

  const checked = checkFormula(formula, {
    column: (named) => {
      const [found, again] = columns.filter((column) => column.name === named);
      if (found === undefined) return null;
      if (again !== undefined) return "ambiguous";
      return {
        type: found.type,
        magnitude: currency === null ? null : magnitudeOf(found, currency),
      };
    },
    measure: () => null,
    table: () => false,
    variable: () => null,
  });
  if (!checked.ok) return checked;
  if (checked.level !== "row" && checked.level !== "value") {
    return failed(formulaProblem([], "mixed_levels", { levels: ["row", checked.level] }));
  }
  return checked;
}

/** What is wrong with the calculated columns of a dataset, all of it. */
export function checkCalculatedColumns(
  columns: Columns,
  currency: string | null = null,
): { readonly path: string; readonly problem: string }[] {
  const out: { path: string; problem: string }[] = [];
  const names = new Map<string, number>();
  for (const { name } of columns) names.set(name, (names.get(name) ?? 0) + 1);
  let calculated = false;
  columns.forEach((column, index) => {
    const { name, formula, type } = column;
    if (formula === undefined) {
      // The rows of the query go by place: nothing is put in between.
      if (calculated) out.push({ path: `columns[${index}]`, problem: "calculated_not_last" });
      return;
    }
    calculated = true;
    if ((names.get(name) ?? 0) > 1) {
      out.push({ path: `columns[${index}].name`, problem: "duplicate" });
      return;
    }
    const checked = checkColumnFormula(columns, { name, formula }, currency);
    if (!checked.ok) {
      const [first] = checked.problems;
      out.push({ path: `columns[${index}].formula`, problem: first?.reason ?? "syntax" });
    } else if (calculatedType(checked.type) !== type) {
      out.push({ path: `columns[${index}].type`, problem: "calculated_type" });
    }
  });
  return out;
}

/**
 * The columns of a dataset after running its query again: those the query brings now, each with the settings it
 * had, and the calculated ones, with the type their formula gives over what there is now. `measured` may already
 * bring the calculated ones: whoever ran it completed the rows.
 */
export function measuredWithCalculated(
  previous: Columns,
  measured: readonly DatasetColumn[],
): DatasetColumn[] {
  const calculated = previous.filter((column) => column.formula !== undefined);
  const names = new Set(calculated.map(({ name }) => name));
  const queried = mergeMeasuredColumns(
    queriedColumns(previous),
    measured.filter(({ name }) => !names.has(name)),
  );
  const expanded = new Map(calculatedColumns(previous).map((one) => [one.name, one.formula]));
  return [
    ...queried,
    ...calculated.map((column): DatasetColumn => {
      const { name } = column;
      // With the others in their place: if what one gives changes, so does what comes out of it.
      const formula = expanded.get(name);
      if (formula === undefined) return column;
      const checked = checkColumnFormula(queried, { name, formula }, null);
      // One that no longer fits stays as it was: whoever edits is told, and fixes it.
      if (!checked.ok) return column;
      const [now] = mergeMeasuredColumns(
        [column],
        [plainColumn(name, calculatedType(checked.type))],
      );
      return { ...(now ?? column), formula: column.formula };
    }),
  ];
}

/**
 * The same decision, also over the calculated columns: each one is as closed as the most closed of those
 * it comes from. It is worked out with the columns that are going to be read, and never saved: whoever
 * marks a column closes what comes out of it too.
 */
export function accessOverCalculated<Decision extends AccessDecision>(
  decision: Decision,
  columns: Columns,
): Decision;
export function accessOverCalculated(
  decision: AccessDecision | null,
  columns: Columns,
): AccessDecision | null;
export function accessOverCalculated(
  decision: AccessDecision | null,
  columns: Columns,
): AccessDecision | null {
  if (decision === null || (decision.masked.length === 0 && decision.hidden.length === 0)) {
    return decision;
  }
  const hidden = withCalculatedFrom(decision.hidden, columns);
  const masked = withCalculatedFrom(decision.masked, columns);
  for (const name of hidden) masked.delete(name);
  const before = new Set([...decision.masked, ...decision.hidden]);
  const closed = [...masked, ...hidden];
  const derived = closed.filter((name) => !before.has(name));
  const raised = decision.masked.some((name) => hidden.has(name));
  if (derived.length === 0 && !raised) return decision;
  return {
    ...decision,
    masked: [...masked].sort(),
    hidden: [...hidden].sort(),
    derived: derived.sort(),
  };
}
