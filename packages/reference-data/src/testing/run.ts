/** For the tests: a run that gathers the rows in memory, with a small scale. */
import { type Config, SIZES } from "../config";
import { generate, type Manifest } from "../generate";
import { type Row, TABLE_NAMES, TABLES, type TableName, type Value } from "../schema";
import type { ClockRule } from "../time";

/** A made-up time rule, with a clock change: the last Sunday of March and of October. */
export const TEST_CLOCK: ClockRule = {
  offsetMinutes: 60,
  daylight: {
    offsetMinutes: 120,
    starts: { month: 3, week: -1, weekday: 6, hour: 2 },
    ends: { month: 10, week: -1, weekday: 6, hour: 3 },
  },
};

/** Four years of history, with the cutoff at half past. */
export const TEST_CONFIG: Config = {
  seed: "referencia",
  from: "2022-11-01",
  cutoff: "2026-11-01T17:30:00Z",
  clock: TEST_CLOCK,
  currencyDecimals: 2,
  size: SIZES.chico,
};

/** Two months of history and the minimum of everything, for what only tests a destination. */
export const SHORT_CONFIG: Config = {
  ...TEST_CONFIG,
  from: "2026-08-01",
  cutoff: "2026-10-01T14:30:00Z",
  size: { stores: 10, products: 20, ticketsPerStoreDay: 1, stockedVariants: 1, customers: 25 },
  missingDay: "2026-09-10",
};

export type TableRecord = Readonly<Record<string, Value>>;

export interface Run {
  readonly manifest: Manifest;
  /** The rows of a table, as objects with the name of each column. */
  records(table: TableName): readonly TableRecord[];
  rows(table: TableName): readonly Row[];
}

export async function runInMemory(config: Config): Promise<Run> {
  const rows = new Map<TableName, Row[]>(TABLE_NAMES.map((name) => [name, []]));
  const manifest = await generate(config, {
    async write(table, batch) {
      const kept = rows.get(table);
      for (const row of batch) kept?.push(row);
    },
  });
  const cache = new Map<TableName, readonly TableRecord[]>();
  return {
    manifest,
    rows: (table) => rows.get(table) ?? [],
    records(table) {
      const known = cache.get(table);
      if (known !== undefined) return known;
      const records = (rows.get(table) ?? []).map((row) =>
        Object.fromEntries(TABLES[table].columns.map((c, i) => [c.name, row[i] ?? null])),
      );
      cache.set(table, records);
      return records;
    },
  };
}

/** A decimal written as text, in minimum units, without going through floating point. */
export function minorUnits(value: Value | undefined): number {
  const match = /^(-?)(\d+)\.(\d{2})$/.exec(String(value));
  if (!match) throw new Error(`No es un importe de dos decimales: ${String(value)}`);
  const total = Number(match[2]) * 100 + Number(match[3]);
  return match[1] === "-" ? -total : total;
}
