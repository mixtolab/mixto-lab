/**
 * The calculated columns of a dataset over its rows (ADR 0520): for whoever lists them, in the server and on
 * the screen where they are written. The source works out the same ones around its query, for what it groups,
 * filters or joins (`withCalculatedColumns` of `@mixto/query`).
 *
 * One is not worked out for being there: if the source no longer brings what it needs, it is missing and the
 * others stay.
 */
import { storedColumnName } from "../dataset-schema";
import type { DatasetColumn, DatasetColumnType } from "../datasets";
import { AppError } from "../errors";
import { zoneClock } from "../zone-clock";
import type { FormulaSettings } from "./catalog";
import { type CheckedFormula, checkFormula } from "./check";
import { calculatedColumns, calculatedType } from "./columns";
import { compileFormula, readValue, writeValue } from "./evaluate";
import type { FormulaNode } from "./nodes";

/** What a calculation depends on besides the row. */
export interface CalculationSettings {
  readonly timezone: string;
  readonly weekStart: number;
  /** Today's date in that zone, the same for the whole question. */
  readonly today: string;
}

/** The calculated columns of a dataset and what they are worked out with. */
export interface Calculation {
  /** All the columns of the dataset, as its definition declares them. */
  readonly columns: readonly DatasetColumn[];
  readonly settings: CalculationSettings;
}

export const formulaSettingsOf = ({
  timezone,
  weekStart,
  today,
}: CalculationSettings): FormulaSettings => ({ zone: zoneClock(timezone), weekStart, today });

/**
 * The check of a formula over the columns that are really there. What each figure is in was already looked at
 * on saving: here there is only what it is worked out with.
 */
export const checkOver = (
  formula: FormulaNode,
  typeOf: (name: string) => DatasetColumnType | "ambiguous" | null,
): CheckedFormula =>
  checkFormula(formula, {
    column: (name) => {
      const type = typeOf(name);
      return type === null || type === "ambiguous" ? type : { type, magnitude: null };
    },
    measure: () => null,
    table: () => false,
    variable: () => null,
  });

interface SourceColumn {
  readonly name: string;
  readonly type: DatasetColumnType;
}
type Value = string | number | boolean | null;

export interface RowCalculation<Column extends SourceColumn, Cell> {
  /** Those of the source and, after them, the calculated ones. */
  readonly columns: readonly (Column | SourceColumn)[];
  readonly complete: (row: readonly Cell[]) => (Cell | Value)[];
}

/**
 * What completes each row with its calculated columns, or `null` if there is nothing to add.
 *
 * `ready`: the calculated ones the rows already bring, because whoever wrote the query put them there. Any other
 * column of the source that is called the same is left out: the name belongs to the one the dataset declares.
 */
export function calculateRows<Column extends SourceColumn, Cell>(
  source: readonly Column[],
  { columns, settings }: Calculation,
  ready: ReadonlySet<string> = new Set(),
): RowCalculation<Column, Cell> | null {
  const pending = calculatedColumns(columns).filter(({ name }) => !ready.has(name));
  if (pending.length === 0) return null;
  // By the name the dataset gives it: one without a name is called by its place.
  const names = source.map(({ name }, at) => storedColumnName(name, at));
  const places = new Map<string, { at: number; type: DatasetColumnType } | "ambiguous">();
  source.forEach(({ type }, at) => {
    const name = names[at] ?? "";
    places.set(name, places.has(name) ? "ambiguous" : { at, type });
  });
  const own = new Set(pending.map(({ name }) => name));
  const kept = source.flatMap((column, at) => (own.has(names[at] ?? "") ? [] : [{ column, at }]));
  const values = formulaSettingsOf(settings);
  const made = pending.flatMap(({ name, formula }) => {
    const checked = checkOver(formula, (named) => {
      const place = places.get(named);
      return place === undefined ? null : place === "ambiguous" ? place : place.type;
    });
    if (!checked.ok) return [];
    const calculate = compileFormula<readonly Cell[]>(formula, {
      kinds: checked.kinds,
      settings: values,
      division: "float",
      leaf: (node) => {
        if (node.kind !== "column") return null;
        const place = places.get(node.name);
        if (place === undefined || place === "ambiguous") {
          throw new AppError("internal", "A checked formula names a column that is not there");
        }
        const { at, type } = place;
        return (row) => readValue(row[at] ?? null, type);
      },
    });
    return [{ name, type: calculatedType(checked.type), calculate }];
  });
  const whole = kept.length === source.length;
  return {
    columns: [
      ...kept.map(({ column }) => column),
      ...made.map(({ name, type }) => ({ name, type })),
    ],
    complete: (row) => {
      const out: (Cell | Value)[] = whole ? [...row] : kept.map(({ at }) => row[at] ?? null);
      for (const { calculate, type } of made) out.push(writeValue(calculate(row), type));
      return out;
    },
  };
}
