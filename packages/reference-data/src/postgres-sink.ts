/**
 * SQL family: it loads the data into a new Postgres schema, all in one transaction. Either it stays
 * whole or nothing stays. It never writes over a schema that already exists. If two loads ask for
 * the same one at once, the second waits for the first in `create schema` and fails.
 *
 * Who cuts each wait: the connection, `connectTimeoutMs`; a lock, `lockTimeoutMs`, and each
 * statement, `statementTimeoutMs`, on the server and also on the client, in case the network goes
 * down.
 */
import { Client } from "pg";
import type { Config } from "./config";
import { generate, type Manifest } from "./generate";
import { type ColumnType, type Row, TABLE_NAMES, TABLES, type TableName } from "./schema";

export const MANIFEST_TABLE = "manifiesto";

const SQL_TYPES: Record<ColumnType, string> = {
  text: "text",
  integer: "integer",
  decimal: "numeric",
  numeric: "numeric",
  boolean: "boolean",
  date: "date",
  datetime: "timestamptz",
};

/** What is almost always queried: a range of dates. */
const INDEXES: readonly (readonly [TableName, string])[] = [
  ["ventas", "fecha_negocio"],
  ["venta_lineas", "fecha_negocio"],
  ["trafico", "fecha"],
  ["pedidos_exterior", "fecha_local"],
];

export interface PostgresLoadOptions {
  readonly connectionString: string;
  /** The schema that is created. It cannot exist. */
  readonly schema: string;
  readonly connectTimeoutMs?: number;
  readonly lockTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
  /** Runs with everything written and before committing. */
  readonly beforeCommit?: () => Promise<void>;
}

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

function columnType(type: ColumnType, decimals: number): string {
  return type === "decimal" ? `numeric(20, ${decimals})` : SQL_TYPES[type];
}

export async function loadIntoPostgres(
  config: Config,
  options: PostgresLoadOptions,
): Promise<Manifest> {
  const { schema } = options;
  if (!IDENTIFIER.test(schema)) {
    throw new Error("El esquema debe llevar solo minúsculas, dígitos y guion bajo");
  }
  const statementTimeout = options.statementTimeoutMs ?? 30 * 60_000;
  const lockTimeout = options.lockTimeoutMs ?? 30_000;
  const client = new Client({
    connectionString: options.connectionString,
    connectionTimeoutMillis: options.connectTimeoutMs ?? 10_000,
    // The client deadline goes after the server one: normally the server cuts.
    query_timeout: statementTimeout + 10_000,
    keepAlive: true,
  });
  // A connection cut also reaches the statement in progress, which is the one that fails.
  client.on("error", () => {});
  await client.connect();
  try {
    await client.query("begin");
    await client.query(
      "select set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)",
      [String(statementTimeout), String(lockTimeout)],
    );
    await client.query(`create schema "${schema}"`);
    const inserts = new Map<TableName, string>();
    for (const name of TABLE_NAMES) {
      const { columns } = TABLES[name];
      const types = columns.map((c) => columnType(c.type, config.currencyDecimals));
      await client.query(
        `create table "${schema}"."${name}" (${columns
          .map((c, i) => `"${c.name}" ${types[i]}${c.nullable ? "" : " not null"}`)
          .join(", ")})`,
      );
      const arrays = types.map((type, i) => `$${i + 1}::${type.replace(/\(.*\)/, "")}[]`);
      inserts.set(
        name,
        `insert into "${schema}"."${name}" select * from unnest(${arrays.join(", ")})`,
      );
    }
    const manifest = await generate(config, {
      async write(table: TableName, rows: readonly Row[]) {
        const values = TABLES[table].columns.map((_, column) => rows.map((row) => row[column]));
        await client.query(inserts.get(table) ?? "", values);
      },
    });
    // Keys and indexes, after loading.
    for (const name of TABLE_NAMES) {
      const { primaryKey } = TABLES[name];
      if (primaryKey.length > 0) {
        await client.query(
          `alter table "${schema}"."${name}" add primary key (${primaryKey.map((c) => `"${c}"`).join(", ")})`,
        );
      }
    }
    for (const [table, column] of INDEXES) {
      await client.query(`create index on "${schema}"."${table}" ("${column}")`);
    }
    await client.query(
      `create table "${schema}"."${MANIFEST_TABLE}" (version integer not null, contenido jsonb not null)`,
    );
    await client.query(`insert into "${schema}"."${MANIFEST_TABLE}" values ($1, $2)`, [
      manifest.schemaVersion,
      JSON.stringify(manifest),
    ]);
    for (const name of TABLE_NAMES) await client.query(`analyze "${schema}"."${name}"`);
    await options.beforeCommit?.();
    await client.query("commit");
    return manifest;
  } finally {
    // Closing without committing undoes everything.
    await client.end();
  }
}
