/**
 * The measures by formula of a model (ADR 0228, point 7): what `data-model.ts` checks about them.
 *
 * - `checkModelFormulas` looks at the document alone: names, cycles, from which table each summary is
 *   seen.
 * - `checkModelFormulaKinds` looks at the types, the levels and the currencies, with the real
 *   columns.
 *
 * A formula's problem comes out with the path of the piece that has it:
 * `/measures/margen/value/formula/args/0`.
 */
import type { DataModel, DataModelMeasure, DataModelProblemReason } from "./data-model";
import type { DatasetColumn, DatasetColumnType } from "./datasets";
import type { ProblemParam } from "./documents-problems";
import { type Magnitude, magnitudeOf } from "./format";
import { FORMULA_FUNCTIONS, type FormulaType, isCut } from "./formula/catalog";
import { checkFormula, type FormulaKind, type FormulaScope } from "./formula/check";
import { formulaDivides } from "./formula/divides";
import { expandFormula } from "./formula/expand";
import { type FormulaMagnitude, shownMagnitude, simpleMagnitude } from "./formula/magnitudes";
import { namesIn } from "./formula/names";
import type { FormulaCallNode, FormulaNode } from "./formula/nodes";
import { formulaStorageProblem } from "./formula/schema";

type Path = readonly PropertyKey[];
type Report = (
  path: Path,
  reason: DataModelProblemReason,
  params?: Record<string, ProblemParam>,
) => void;

export type DataModelFormulaMeasure = Extract<DataModelMeasure, { value: { kind: "formula" } }>;
export type DataModelAggregateMeasure = Exclude<DataModelMeasure, DataModelFormulaMeasure>;
export const isFormulaMeasure = (measure: DataModelMeasure): measure is DataModelFormulaMeasure =>
  measure.value.kind === "formula";

/** The table of the column that a measure puts together. */
export const dataModelColumnTable = (measure: DataModelAggregateMeasure): string =>
  ("columnTable" in measure.value ? measure.value.columnTable : undefined) ?? measure.table;

/** Whether the measure, or any of those it uses, calls one of those functions. */
function calls(model: DataModel, name: string, functions: ReadonlySet<string>): boolean {
  const seen = new Set<string>();
  const inside = (node: FormulaNode): boolean => {
    if (node.kind === "measure") return uses(node.name);
    return node.kind === "call" && (functions.has(node.fn) || node.args.some(inside));
  };
  const uses = (one: string): boolean => {
    if (seen.has(one) || !Object.hasOwn(model.measures, one)) return false;
    seen.add(one);
    const measure = model.measures[one];
    return measure !== undefined && isFormulaMeasure(measure) && inside(measure.value.formula);
  };
  return uses(name);
}

const RUNNING: ReadonlySet<string> = new Set(["running"]);
const COMPARISON: ReadonlySet<string> = new Set(["compared", "change"]);

/** Whether the measure carries a running total: its figure depends on the order of the rows. */
export const usesRunning = (model: DataModel, name: string): boolean => calls(model, name, RUNNING);

/** Whether the measure already looks at the period the question compares with. */
export const usesComparison = (model: DataModel, name: string): boolean =>
  calls(model, name, COMPARISON);

/** The sets a measure looks at, its own and those of the measures it uses. */
export function measureSets(model: DataModel, name: string): string[] {
  const found = new Set<string>();
  const seen = new Set<string>();
  const visit = (one: string): void => {
    const measure = Object.hasOwn(model.measures, one) ? model.measures[one] : undefined;
    if (measure === undefined || seen.has(one)) return;
    seen.add(one);
    for (const set of measure.sets ?? []) found.add(set);
    if (isFormulaMeasure(measure)) {
      for (const used of namesIn(measure.value.formula).measures) visit(used.name);
    }
  };
  visit(name);
  return [...found];
}

/** Whether a measure says by itself which values have it: no set, no other period and no running total. */
export const isPlainMeasure = (model: DataModel, name: string): boolean =>
  measureSets(model, name).length === 0 &&
  !usesComparison(model, name) &&
  !usesRunning(model, name);

/** Where the currency of the amounts that do not name their own comes from. */
type CurrencySource = NonNullable<DataModelFormulaMeasure["value"]["currency"]>;

/** The document path of a place in the formula. */
const formulaPath = (measure: string, path: readonly number[]): Path => [
  "measures",
  measure,
  "value",
  "formula",
  ...path.flatMap((at) => ["args", at]),
];
/** The same, from the written path of a formula problem: `/args/0/args/1`. */
const problemPath = (measure: string, pointer: string): Path =>
  formulaPath(
    measure,
    pointer
      .split("/")
      .filter((part) => /^\d+$/.test(part))
      .map(Number),
  );

type Reaches = (from: string, to: string) => boolean;

export interface ModelFormulaTools {
  readonly bad: Report;
  /** Whether one table can be reached from another, even if by more than one path. */
  readonly reaches: Reaches;
  /** Records at `path` the problem of not reaching, or of there being more than one path. */
  readonly reach: (from: string, to: string, path: Path) => void;
}

/** What can be known about a formula without looking at the datasets. `only`: the ones to look at. */
export function checkModelFormulas(
  model: DataModel,
  tools: ModelFormulaTools,
  only?: ReadonlySet<string>,
): void {
  for (const [name, measure] of Object.entries(model.measures)) {
    if (only !== undefined && !only.has(name)) continue;
    if (isFormulaMeasure(measure)) checkOne(model, name, measure, tools);
  }
}

function checkOne(
  model: DataModel,
  name: string,
  measure: DataModelFormulaMeasure,
  { bad, reaches, reach }: ModelFormulaTools,
): void {
  const { formula, currency } = measure.value;
  const stored = formulaStorageProblem(formula);
  if (stored !== null) {
    bad(formulaPath(name, []), stored);
    return;
  }
  const measures = new Map(Object.entries(model.measures));
  const expanded = expandFormula(formula, (node) => {
    const used = node.kind === "measure" ? measures.get(node.name) : undefined;
    if (node.kind !== "measure" || !used || !isFormulaMeasure(used)) return null;
    return { key: node.name, name: node.name, formula: used.value.formula };
  });
  if (!expanded.ok) {
    const { path, reason, params } = expanded.problem;
    bad(problemPath(name, path), reason, params);
    return;
  }

  let broken = false;
  const fail: Report = (path, reason, params) => {
    broken = true;
    bad(path, reason, params);
  };
  const hasTable = (table: string, path: Path) => {
    if (Object.hasOwn(model.tables, table)) return true;
    fail(path, "unknown_table", { name: table });
    return false;
  };
  const isDimension = (one: string) =>
    Object.hasOwn(model.dimensions, one) || model.time?.dimension === one;

  const bases: string[] = [];
  const visit = (node: FormulaNode, path: readonly number[]): void => {
    const at = formulaPath(name, path);
    if (node.kind === "column") {
      if (node.table === undefined) fail(at, "unknown_name", { name: node.name, table: null });
      else hasTable(node.table, at);
    } else if (node.kind === "table") hasTable(node.name, at);
    else if (node.kind === "measure") {
      if (!measures.has(node.name)) fail(at, "unknown_name", { name: node.name, table: null });
    } else if (node.kind === "variable") {
      // A metric is worth the same everywhere: it does not depend on the page where it is shown.
      fail(at, "unknown_name", { name: node.name, table: null });
    } else if (node.kind === "call") {
      const fn = FORMULA_FUNCTIONS.get(node.fn);
      if (!fn) fail(at, "unknown_function", { name: node.fn });
      node.args.forEach((arg, i) => {
        // A cut is a dimension of the model: a question is cut by those, not by columns.
        if (fn && isCut(fn, i)) {
          if (arg.kind === "column" && (arg.table !== undefined || !isDimension(arg.name))) {
            fail(formulaPath(name, [...path, i]), "unknown_dimension", { name: arg.name });
          }
        } else visit(arg, [...path, i]);
      });
      if (fn?.use === "summary" && !broken) {
        const base = baseOf(node, reaches);
        if (base === null) {
          const tables = namedTables(node);
          if (tables.length > 0) fail(at, "many_to_many", { tables });
          // `COUNTROWS()`: in a model one has to say of which table.
          else if (node.fn === "countrows") fail(at, "table_not_named");
          return;
        }
        bases.push(base);
        for (const table of namedTables(node)) reach(base, table, at);
      }
    }
  };
  visit(formula, []);
  if (broken) return;
  const snapshots = bases.some((table) => model.tables[table]?.kind === "snapshot");
  if (snapshots && !measure.overTime) bad(["measures", name, "overTime"], "over_time_required");
  if (!snapshots && measure.overTime) bad(["measures", name, "overTime"], "over_time_not_allowed");
  if (currency?.kind === "column") {
    currency.columns.forEach(({ table }, i) => {
      const at = ["measures", name, "value", "currency", "columns", i, "table"];
      if (!Object.hasOwn(model.tables, table)) bad(at, "unknown_table", { name: table });
    });
  }
}

/** The tables that a summary names, in order. In `COUNTROWS([ventas], …)`, that one first. */
function namedTables(summary: FormulaCallNode): string[] {
  const { columns, tables } = namesIn(summary);
  const named = columns.flatMap(({ table }) => (table === undefined ? [] : [table]));
  return [...new Set([...tables.map((table) => table.name), ...named])];
}

/**
 * The table whose rows a summary puts together: the one that reaches all the others it names (ADR
 * 0228, point 7.1). Between two one-to-one tables that reach each other, the first one named.
 * `null`: none.
 */
export function baseOf(summary: FormulaCallNode, reaches: Reaches): string | null {
  const all = namedTables(summary);
  const [first] = all;
  // The one counted is the one named, not another that reaches it.
  const candidates = summary.args[0]?.kind === "table" && first !== undefined ? [first] : all;
  return candidates.find((from) => all.every((to) => reaches(from, to))) ?? null;
}

/** The tables whose rows a measure puts together, also through the measures it uses. */
export function measureBases(model: DataModel, name: string, reaches: Reaches): string[] {
  const found = new Set<string>();
  const seen = new Set<string>();
  const inside = (node: FormulaNode): void => {
    if (node.kind === "measure") visit(node.name);
    if (node.kind !== "call") return;
    if (FORMULA_FUNCTIONS.get(node.fn)?.use === "summary") {
      const base = baseOf(node, reaches);
      if (base !== null) found.add(base);
    } else for (const arg of node.args) inside(arg);
  };
  const visit = (one: string): void => {
    const measure = Object.hasOwn(model.measures, one) ? model.measures[one] : undefined;
    if (measure === undefined || seen.has(one)) return;
    seen.add(one);
    if (isFormulaMeasure(measure)) inside(measure.value.formula);
    else found.add(measure.table);
  };
  visit(name);
  return [...found];
}

// ── What is divided ────────────────────────────────────────────────────────────────────

/** What is still a division after summarizing a column that already is one. */
const KEEPS_DIVISION: ReadonlySet<string> = new Set(["sum", "min", "max"]);

/**
 * Whether a measure's figure comes out of a division (`WidgetColumn.divided`, ADR 0261): an
 * average, also that of a snapshot's dates, a ratio, a change, and whatever is computed with them.
 * `columnDivides`: a calculated column of a table that already is one (ADR 0520).
 */
export function measureDivides(
  model: DataModel,
  name: string,
  columnDivides: (table: string, column: string) => boolean = () => false,
): boolean {
  const seen = new Set<string>();
  const byMeasure = (name: string): boolean => {
    const measure = Object.hasOwn(model.measures, name) ? model.measures[name] : undefined;
    // Each measure is looked at once: that way a cycle, which the document does not admit, does not
    // go around in circles either.
    if (measure === undefined || seen.has(name)) return false;
    seen.add(name);
    if ("overTime" in measure && measure.overTime === "average") return true;
    if (isFormulaMeasure(measure)) {
      return formulaDivides(
        measure.value.formula,
        byMeasure,
        ({ table, name }) => table !== undefined && columnDivides(table, name),
      );
    }
    if (measure.value.kind !== "aggregate") return false;
    if (measure.value.agg === "avg") return true;
    return (
      "column" in measure.value &&
      KEEPS_DIVISION.has(measure.value.agg) &&
      columnDivides(dataModelColumnTable(measure), measure.value.column)
    );
  };
  return byMeasure(name);
}

// ── Against the datasets ───────────────────────────────────────────────────────────────

/** The name that tells apart a currency that comes from another column. */
const columnCurrency = (source: Extract<CurrencySource, { kind: "column" }>): Magnitude => ({
  kind: "currency",
  name: [...source.columns.map(({ table, column }) => `${table}.${column}`), source.fallback ?? ""]
    .filter((part) => part !== "")
    .join(", "),
});

/** What currency an amount that does not name its own is in. */
function fromSource(
  source: CurrencySource | undefined,
  workspace: string | null,
): { readonly magnitude: Magnitude; readonly varies: boolean } {
  if (source?.kind === "column") return { magnitude: columnCurrency(source), varies: true };
  const name = source?.kind === "fixed" ? source.currency : (workspace ?? "");
  return { magnitude: { kind: "currency", name }, varies: false };
}

export interface ModelFormulaFacts extends ModelFormulaTools {
  readonly warn: Report;
  /**
   * The column, if it appears exactly once and is usable in a formula. Records the problem if not.
   */
  readonly column: (
    table: string,
    name: string,
    path: Path,
    types?: readonly DatasetColumnType[],
  ) => DatasetColumn | undefined;
  /**
   * What a measure that puts together a column hands over, or `null` if that measure has a problem.
   */
  readonly aggregate: (name: string, measure: DataModelAggregateMeasure) => DatasetColumn | null;
  /** The workspace currency, the one that applies to an amount nobody names. */
  readonly workspaceCurrency: string | null;
}

/** What each part of the formula of a sound measure is. */
export type ModelFormulaKinds = ReadonlyMap<string, ReadonlyMap<FormulaNode, FormulaKind>>;

/** The types, the levels and the currencies of each measure by formula. */
export function checkModelFormulaKinds(
  model: DataModel,
  facts: ModelFormulaFacts,
): ModelFormulaKinds {
  const { bad, warn, reaches, reach, workspaceCurrency } = facts;
  const measures = new Map(Object.entries(model.measures));
  const known = new Map<string, FormulaKind | null>();
  const sound = new Map<string, ReadonlyMap<FormulaNode, FormulaKind>>();
  /**
   * With rates, the question can ask for the amounts in any currency and each total arrives converted
   * (ADR 0228, 7.5). That is why two totals in different currencies can be put together, and a written
   * number cannot be added to them: it is not known in which one it is. If the question asks for none,
   * whoever computes decides it.
   */
  const total = (magnitude: FormulaMagnitude | null): FormulaMagnitude | null => {
    if (magnitude === null || model.rates === undefined) return magnitude;
    const name = model.rates.baseCurrency;
    const any = (one: Magnitude | null): Magnitude | null =>
      one?.kind === "currency" ? { kind: "currency", name } : one;
    const [of, per] = [any(magnitude.of), any(magnitude.per)];
    return [of, per].some((one) => one?.kind === "currency")
      ? { of, per, varies: true }
      : magnitude;
  };

  const aggregateKind = (name: string, measure: DataModelAggregateMeasure): FormulaKind | null => {
    const column = facts.aggregate(name, measure);
    if (column === null || column.type === "binary") return null;
    const { format } = measure;
    let magnitude: FormulaMagnitude | null = null;
    if (format?.kind === "currency" && column.currency === null) {
      const from = fromSource(format.currency, workspaceCurrency);
      magnitude = simpleMagnitude(from.magnitude, from.varies);
    } else if (format?.kind === "number" && format.unit !== undefined) {
      magnitude = simpleMagnitude({ kind: "unit", name: format.unit });
    } else if (format?.kind !== "percent") {
      magnitude = simpleMagnitude(magnitudeOf(column, workspaceCurrency ?? undefined));
    }
    return { type: column.type, level: "total", magnitude: total(magnitude) };
  };

  const kindOf = (name: string): FormulaKind | null => {
    const found = known.get(name);
    if (found !== undefined) return found;
    // A cycle was already rejected by looking at the document; if one gets here anyway, it does not
    // keep going around.
    known.set(name, null);
    const measure = measures.get(name);
    let kind: FormulaKind | null = null;
    if (measure)
      kind = isFormulaMeasure(measure) ? check(name, measure) : aggregateKind(name, measure);
    known.set(name, kind);
    return kind;
  };

  const check = (name: string, measure: DataModelFormulaMeasure): FormulaKind | null => {
    const { formula, currency } = measure.value;
    let broken = false;
    const columns = new Map<string, DatasetColumn>();
    const key = (table: string, column: string) => JSON.stringify([table, column]);
    const source = fromSource(currency, workspaceCurrency);
    const unnamed = (column: DatasetColumn) =>
      column.format === "currency" && (column.currency ?? null) === null;

    const visit = (node: FormulaNode, path: readonly number[]): void => {
      const at = formulaPath(name, path);
      if (node.kind === "column" && node.table !== undefined) {
        if (columns.has(key(node.table, node.name))) return;
        const { table, name: named } = node;
        const column = facts.column(table, named, at);
        if (!column) broken = true;
        else {
          columns.set(key(table, named), column);
          if (currency === undefined && unnamed(column)) {
            const path = ["measures", name, "value", "currency"];
            warn(path, "currency_not_declared", { table, column: named });
          }
        }
      } else if (node.kind === "measure" && kindOf(node.name) === null) {
        bad(at, "broken_measure", { name: node.name });
        broken = true;
      } else if (node.kind === "call") {
        node.args.forEach((arg, i) => {
          visit(arg, [...path, i]);
        });
        // The row's currency has to be seen from the table being added up.
        if (FORMULA_FUNCTIONS.get(node.fn)?.use !== "summary" || currency?.kind !== "column")
          return;
        const amounts = namesIn(node).columns.some(({ table, name: column }) => {
          const one = columns.get(key(table ?? "", column));
          return one !== undefined && unnamed(one);
        });
        const base = baseOf(node, reaches);
        if (!amounts || base === null) return;
        currency.columns.forEach(({ table }, i) => {
          reach(base, table, ["measures", name, "value", "currency", "columns", i, "table"]);
        });
      }
    };
    visit(formula, []);
    if (currency?.kind === "column") {
      currency.columns.forEach(({ table, column }, i) => {
        const at = ["measures", name, "value", "currency", "columns", i, "column"];
        if (!facts.column(table, column, at, ["text"])) broken = true;
      });
    }
    // A column that already names that same currency does not contradict it.
    const said = source.varies ? null : source.magnitude.name;
    const takes = (column: DatasetColumn) =>
      unnamed(column) || (column.format === "currency" && column.currency === said);
    if (!broken && currency !== undefined && ![...columns.values()].some(takes)) {
      bad(["measures", name, "value", "currency"], "currency_not_used");
      broken = true;
    }
    if (broken) return null;

    const scope: FormulaScope = {
      column: (column, table) => {
        if (table === undefined) {
          // Only a `TOTAL` cut gets here: a dimension.
          const type = dimensionType(column);
          return type && { type, magnitude: null };
        }
        const found = columns.get(key(table, column));
        if (!found || found.type === "binary") return null;
        if (unnamed(found)) return { type: found.type, ...source };
        return { type: found.type, magnitude: magnitudeOf(found, undefined) };
      },
      measure: (one) => {
        const kind = kindOf(one);
        if (!kind || (kind.level !== "total" && kind.level !== "result")) return null;
        return { type: kind.type, level: kind.level, magnitude: kind.magnitude };
      },
      table: (table) => Object.hasOwn(model.tables, table),
      variable: () => null,
      total,
    };
    const checked = checkFormula(formula, scope);
    if (!checked.ok) {
      for (const { path, reason, params } of checked.problems) {
        bad(problemPath(name, path), reason, params);
      }
      return null;
    }
    const { type, level, magnitude } = checked;
    if (level !== "total" && level !== "result") {
      bad(formulaPath(name, []), "wrong_level", { expected: "total", actual: level });
      return null;
    }
    const kind = checkFormat(name, measure, { type, level, magnitude }, bad);
    if (kind !== null) sound.set(name, checked.kinds);
    return kind;
  };

  const dimensionType = (name: string): FormulaType | null => {
    // By the common date, cuts are by periods: each one is a date.
    if (model.time?.dimension === name) return "date";
    const dimension = Object.hasOwn(model.dimensions, name) ? model.dimensions[name] : undefined;
    // Only the name of the cut matters: the dimension checks its column.
    return dimension ? "text" : null;
  };

  for (const name of measures.keys()) kindOf(name);
  return sound;
}

/**
 * Kilos per box has no name until someone gives it one with `format.unit`, and from there on it is that
 * one for whoever uses the measure.
 */
export function withOwnUnit({ format }: DataModelFormulaMeasure, kind: FormulaKind): FormulaKind {
  const unit = format?.kind === "number" ? format.unit : undefined;
  if (unit === undefined || shownMagnitude(kind.magnitude) !== null) return kind;
  return { ...kind, magnitude: simpleMagnitude({ kind: "unit", name: unit }) };
}

/** What the person said about how it is shown, against what the formula delivers. */
function checkFormat(
  name: string,
  measure: DataModelFormulaMeasure,
  kind: FormulaKind,
  bad: Report,
): FormulaKind | null {
  const { format } = measure;
  if (format === undefined) return kind;
  const at = ["measures", name, "format"];
  if (!["integer", "decimal", "float"].includes(kind.type)) {
    bad(at, "wrong_type", { expected: ["integer", "decimal", "float"], actual: kind.type });
    return null;
  }
  const shown = shownMagnitude(kind.magnitude);
  if (format.kind === "currency") {
    if (shown?.kind === "currency") return kind;
    // A calculation that does not give an amount is not shown with the sign of a currency. With nothing
    // that says what it is in, what is missing is somewhere else: the column it adds up is not marked.
    if (shown === null) bad(at, "not_an_amount");
    else bad(at, "shown_in_another_unit", { expected: shown.name, actual: format.kind });
    return null;
  }
  const unit = format.kind === "number" ? format.unit : undefined;
  const clash = format.kind === "percent" || unit !== undefined ? shown : null;
  if (clash && !(clash.kind === "unit" && clash.name === unit)) {
    bad(at, "shown_in_another_unit", { expected: clash.name, actual: unit ?? null });
    return null;
  }
  return withOwnUnit(measure, kind);
}
