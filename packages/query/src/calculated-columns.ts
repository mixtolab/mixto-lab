/**
 * The calculated columns of a dataset around its query (ADR 0520), for what the source groups, filters or joins.
 * It writes only what the question names. Over the rows that are listed the app works out the same ones
 * (`calculateRows` of `@mixto/core/formula`); the conformance of each source demands that they agree.
 */
import type { QueryParam, SqlDialect } from "@mixto/connectors";
import { AppError, type DatasetColumn } from "@mixto/core";
import {
  type Calculation,
  calculatedColumns,
  checkOver,
  type FormulaKind,
  type FormulaNode,
  formulaSettingsOf,
} from "@mixto/core/formula";
import type { CompiledQuery } from "./compile";
import { sourceWithFormulas } from "./formula-source";
import type { SourceColumnRef } from "./pushdown";
import type { DatetimeKind } from "./source-shape";

/**
 * The same kinds, also of the calculated columns that give a date and time: one gives what the columns it
 * comes from are, if they agree.
 */
export function kindsOverCalculated(
  kinds: Readonly<Record<string, DatetimeKind>>,
  columns: readonly DatasetColumn[],
): Record<string, DatetimeKind> {
  const types = new Map(columns.map(({ name, type }) => [name, type]));
  const out = { ...kinds };
  for (const { name, uses } of calculatedColumns(columns)) {
    if (types.get(name) !== "datetime") continue;
    const moments = uses.filter((one) => types.get(one) === "datetime");
    const [first, ...others] = new Set(moments.map((one) => kinds[one]));
    if (first !== undefined && others.length === 0) out[name] = first;
  }
  return out;
}

// ── Around the query ──────────────────────────────────────────────────────────────────────

export interface CalculatedSource extends Calculation {
  /**
   * The type with which the source says it delivers each column, where it was already read. Without it, the
   * declared one.
   */
  readonly types?: readonly SourceColumnRef[] | undefined;
  /** What each date and time column brings. One that is missing cannot be used in a calculation. */
  readonly datetimes: Readonly<Record<string, DatetimeKind>>;
  /** The calculated ones the query already brings. */
  readonly ready?: ReadonlySet<string> | undefined;
}

/** Of these names, which are calculated columns that are still to be calculated. */
export function calculatedAmong(
  columns: readonly DatasetColumn[],
  names: ReadonlySet<string>,
  ready: ReadonlySet<string> = new Set(),
): string[] {
  return columns
    .filter(({ name, formula }) => formula !== undefined && names.has(name) && !ready.has(name))
    .map(({ name }) => name);
}

/**
 * The query with the calculated columns that `names` names, or the same one if it names none. Besides them it
 * only delivers the other columns of `names`: nobody can read one that is not there.
 *
 * `firstParameter`: the place of its first value, as in `compileQuery`, if it goes inside a larger statement.
 */
export function withCalculatedColumns(
  source: CompiledQuery,
  { columns, types = [], datetimes, settings, ready }: CalculatedSource,
  names: ReadonlySet<string>,
  dialect: SqlDialect,
  { keepOrder, firstParameter = 1 }: { keepOrder: boolean; firstParameter?: number },
): CompiledQuery {
  const wanted = new Set(calculatedAmong(columns, names, ready));
  if (wanted.size === 0) return source;
  const said = new Map(types.map(({ name, type }) => [name, type]));
  const times = new Map<string, number>();
  for (const { name } of columns) times.set(name, (times.get(name) ?? 0) + 1);
  const brought = columns
    // Of two with the same name none can be named, not even to let it through.
    .filter(
      ({ name, formula }) =>
        times.get(name) === 1 && (formula === undefined || ready?.has(name) === true),
    )
    .map(({ name, type }): SourceColumnRef => ({ name, type: said.get(name) ?? type }));
  const typeOf = new Map(brought.map(({ name, type }) => [name, type]));

  const kinds = new Map<FormulaNode, FormulaKind>();
  const calculated = calculatedColumns(columns).filter(({ name }) => wanted.has(name));
  const found = new Set(calculated.map(({ name }) => name));
  for (const { formula } of calculated) {
    const checked = checkOver(formula, (name) =>
      (times.get(name) ?? 0) > 1 ? "ambiguous" : (typeOf.get(name) ?? null),
    );
    if (!checked.ok) throw notCalculated(checked.problems[0]?.reason ?? "syntax");
    for (const [part, kind] of checked.kinds) kinds.set(part, kind);
  }
  if ([...wanted].some((name) => !found.has(name))) throw notCalculated("cycle");

  // What the larger statement already wrote keeps its place; here it only counts.
  const before: QueryParam[] = Array.from({ length: firstParameter - 1 }, () => ({
    name: "before",
    type: "text",
    value: null,
  }));
  const taken = new Set(before);
  const made = sourceWithFormulas(
    { ...source, params: [...before, ...source.params] },
    {
      columns: brought,
      keep: brought.filter(({ name }) => names.has(name)).map(({ name }) => name),
      calculated,
      summaries: [],
      kinds,
      datetimes: Object.fromEntries(
        Object.entries(datetimes).map(([name, kind]) => [
          name,
          kind === "wall" ? ("clock" as const) : kind,
        ]),
      ),
      settings: formulaSettingsOf(settings),
      timezone: settings.timezone,
      keepOrder,
    },
    dialect,
    // Who receives each column is decided outside, where the whole policy is.
    null,
  ).source;
  return { ...made, params: made.params.filter((param) => !taken.has(param)) };
}

const notCalculated = (reason: string) =>
  new AppError("validation_failed", "A calculated column does not fit the columns of the source", {
    details: { reason },
  });
