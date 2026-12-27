/** Para las pruebas: una corrida que junta en memoria las filas, con una escala chica. */
import { type Config, SIZES } from "../config";
import { generate, type Manifest } from "../generate";
import { type Row, TABLE_NAMES, TABLES, type TableName, type Value } from "../schema";
import type { ClockRule } from "../time";

/** Una regla de hora inventada, con cambio de hora: el último domingo de marzo y de octubre. */
export const TEST_CLOCK: ClockRule = {
  offsetMinutes: 60,
  daylight: {
    offsetMinutes: 120,
    starts: { month: 3, week: -1, weekday: 6, hour: 2 },
    ends: { month: 10, week: -1, weekday: 6, hour: 3 },
  },
};

/** Cuatro años de historia, con el corte a media hora. */
export const TEST_CONFIG: Config = {
  seed: "referencia",
  from: "2022-11-01",
  cutoff: "2026-11-01T17:30:00Z",
  clock: TEST_CLOCK,
  currencyDecimals: 2,
  size: SIZES.chico,
};

/** Dos meses de historia y lo mínimo de todo, para lo que solo prueba un destino. */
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
  /** Las filas de una tabla, como objetos con el nombre de cada columna. */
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

/** Un decimal escrito como texto, en unidades mínimas, sin pasar por coma flotante. */
export function minorUnits(value: Value | undefined): number {
  const match = /^(-?)(\d+)\.(\d{2})$/.exec(String(value));
  if (!match) throw new Error(`No es un importe de dos decimales: ${String(value)}`);
  const total = Number(match[2]) * 100 + Number(match[3]);
  return match[1] === "-" ? -total : total;
}
