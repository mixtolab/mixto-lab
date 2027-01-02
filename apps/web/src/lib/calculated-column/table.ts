/**
 * The rows that were read with their calculated columns worked out here (ADR 0520), and not as they arrived: so a
 * formula gives its values while it is written, without asking the source again.
 */
import type { DatasetColumn } from "@mixto/core";
import {
  type CalculationSettings,
  columnCalculations,
  withCalculatedFrom,
} from "@mixto/core/formula";
import type { Cells, TableColumn, TableRows } from "@/lib/dataset-table/table-rows";

const NOTHING: Cells = () => null;

/**
 * What the source brought, without what was calculated over it on the way nor what a calculated column takes the
 * name of.
 */
export function queriedRows(read: TableRows, calculated: ReadonlySet<string>): TableRows {
  const kept = read.columns.flatMap((column, at) =>
    column.calculated === true || calculated.has(column.name) ? [] : [at],
  );
  if (kept.length === read.columns.length) return read;
  const first = kept.length;
  // What was calculated goes last, so cutting is enough; otherwise each row is put together again.
  const inOrder = kept.every((at, index) => at === index);
  return {
    ...read,
    columns: kept.flatMap((at) => read.columns[at] ?? []),
    rows: read.rows.map((row) => (inOrder ? row.slice(0, first) : kept.map((at) => row[at]))),
  };
}

/**
 * Works out the value of a row the first time it is asked for, and keeps it: the rows in sight do not wait for a
 * hundred thousand that are not.
 */
function onDemand({ rows }: TableRows, value: (row: readonly unknown[]) => unknown): Cells {
  const known: unknown[] = new Array(rows.length);
  return (at) => {
    const before = known[at];
    if (before !== undefined) return before;
    const row = rows[at];
    if (row === undefined) return undefined;
    const now = value(row);
    known[at] = now;
    return now;
  };
}

interface Made {
  /** The formula and what it is calculated over: with the same one, the same values. */
  readonly key: string;
  readonly column: TableColumn;
  readonly cells: Cells;
}

export type Calculator = (
  read: TableRows,
  columns: readonly DatasetColumn[],
  settings: CalculationSettings,
) => TableRows;

const sameColumn = (one: TableColumn, other: TableColumn): boolean =>
  one.name === other.name && one.type === other.type && one.masked === other.masked;

/**
 * Puts the calculated columns of a table beside the rows that were read, in the order they are declared. It remembers
 * the last answer: a column whose formula is still the same keeps its values, also with another name, and with nothing
 * changed it is the same table.
 */
export function createCalculator(): Calculator {
  let last: {
    readonly read: TableRows;
    readonly names: string;
    readonly queried: TableRows;
    readonly settings: string;
    readonly made: readonly Made[];
    readonly table: TableRows;
  } | null = null;
  return (read, columns, settings) => {
    const calculated = columns.filter(({ formula }) => formula !== undefined);
    const own = new Set(calculated.map(({ name }) => name));
    const names = JSON.stringify([...own]);
    const before = last?.read === read ? last : null;
    const again =
      before !== null &&
      (before.names === names || !before.queried.columns.some(({ name }) => own.has(name)));
    const queried = again && before !== null ? before.queried : queriedRows(read, own);
    const said = JSON.stringify(settings);
    const known = new Map(
      again && before?.settings === said ? before.made.map((one) => [one.key, one]) : [],
    );
    const masked = withCalculatedFrom(
      queried.columns.flatMap(({ name, masked: closed }) => (closed === true ? [name] : [])),
      columns,
    );
    const calculations = new Map(
      columnCalculations<unknown>(queried.columns, { columns, settings }).map((one) => [
        one.name,
        one,
      ]),
    );
    const made = calculated.map(({ name, type }): Made => {
      const found = calculations.get(name);
      const one = found?.made ?? null;
      const key = JSON.stringify([one?.type ?? null, one === null ? null : found?.formula]);
      const column: TableColumn = {
        name,
        type: one?.type ?? type,
        calculated: true,
        ...(masked.has(name) ? { masked: true as const } : {}),
        ...(one === null ? { unmade: true as const } : {}),
      };
      const kept = known.get(key);
      if (kept !== undefined) {
        return sameColumn(kept.column, column) ? kept : { key, column, cells: kept.cells };
      }
      return { key, column, cells: one === null ? NOTHING : onDemand(queried, one.value) };
    });
    const unchanged =
      again &&
      made.length === before?.made.length &&
      made.every((one, index) => one === before.made[index]);
    const table =
      unchanged && before !== null
        ? before.table
        : made.length === 0
          ? queried
          : {
              ...queried,
              columns: [...queried.columns, ...made.map(({ column }) => column)],
              own: made.map(({ cells }) => cells),
            };
    last = { read, names, queried, settings: said, made, table };
    return table;
  };
}
