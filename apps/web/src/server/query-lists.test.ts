/**
 * A list goes without a type on the placeholder (team decision of 20-Nov-2026, ADR 0066). Here it
 * is checked end to end, with the real engine and a real Postgres: the query is built by
 * `prepareQuery` with the dialect of the Postgres connector, and the database says what it does
 * with it.
 *
 * The two things that have to stay as they were:
 * - `id in ({{ids}})` over an integer column uses its index;
 * - `codigo in ({{ids}})` over a text column works.
 *
 * The values travel as text, the same as the connector sends them. The data is made up.
 */

import { POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { placeholder, type QueryParam } from "@mixto/connectors";
import type { DatasetParameter } from "@mixto/core";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { type PreparedQuery, prepareQuery, type QueryContext } from "@mixto/query";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const { dialect } = POSTGRES_MANIFEST;

const CONTEXT: QueryContext = {
  user: { email: "ana@ejemplo.test", groups: [] },
  workspace: { timezone: "UTC", weekStart: 1 },
  now: new Date("2031-06-04T12:00:00Z"),
};

const list = (name: string, itemType: "number" | "text"): DatasetParameter => ({
  name,
  label: null,
  required: true,
  type: "list",
  itemType,
  default: null,
  validation: { maxItems: null },
});

const number = (name: string, integer: boolean): DatasetParameter => ({
  name,
  label: null,
  required: true,
  type: "number",
  default: null,
  validation: { min: null, max: null, integer },
});

const SCHEMA = "listas_de_prueba";
const TABLE = `${SCHEMA}.pedidos`;

let t: TestDatabase;

/** Builds the query as the engine builds it for a Postgres connection. */
function prepare(text: string, declarations: DatasetParameter[], input: unknown): PreparedQuery {
  return prepareQuery({ text, declarations, input, context: CONTEXT, dialect });
}

/** The values as text, which is how the connector sends them to the database. */
const textsOf = (params: readonly QueryParam[]) =>
  params.map(({ value }) => (value === null ? null : String(value)));

async function rowsOf(sql: string, params: readonly QueryParam[]): Promise<unknown[][]> {
  const result = await t.db.$client.query({ text: sql, values: textsOf(params), rowMode: "array" });
  return result.rows as unknown[][];
}

/** The database plan for the query, with its values. */
async function planOf(sql: string, params: readonly QueryParam[]): Promise<string> {
  return (await rowsOf(`explain ${sql}`, params)).map((row) => String(row[0])).join("\n");
}

beforeAll(async () => {
  t = await createTestDatabase();
  await t.db.$client.query(
    `create schema ${SCHEMA};
     create table ${TABLE} (id integer primary key, codigo text not null, total numeric not null);
     insert into ${TABLE} select g, g::text, g * 1.5 from generate_series(1, 5000) g;
     create index on ${TABLE} (codigo);
     analyze ${TABLE}`,
  );
});

afterAll(async () => {
  await t?.drop();
});

describe("una lista de números junto a una columna, en Postgres", () => {
  it("la marca de cada elemento va sola, y la del número suelto con su tipo", () => {
    const query = prepare(
      `select id from ${TABLE} where id in ({{ids}}) and total > {{minimo}}`,
      [list("ids", "number"), number("minimo", false)],
      { ids: [7, 8, 9], minimo: 1 },
    );
    expect(query.sql).toBe(
      `select id from ${TABLE} where id in ($1, $2, $3) and total > CAST($4 AS numeric)`,
    );
  });

  it("`id in ({{ids}})` sobre una columna entera sigue usando su índice", async () => {
    const query = prepare(
      `select id from ${TABLE} where id in ({{ids}})`,
      [list("ids", "number")],
      {
        ids: [7, 8, 9],
      },
    );
    const plan = await planOf(query.sql, query.params);
    expect(plan).toContain("pedidos_pkey");
    expect(plan).not.toContain("Seq Scan");
    expect(await rowsOf(`${query.sql} order by id`, query.params)).toEqual([[7], [8], [9]]);
  });

  it("`codigo in ({{ids}})` sobre una columna de texto sigue funcionando", async () => {
    const query = prepare(
      `select id from ${TABLE} where codigo in ({{ids}})`,
      [list("ids", "number")],
      { ids: [7, 8, 9] },
    );
    expect(await rowsOf(`${query.sql} order by id`, query.params)).toEqual([[7], [8], [9]]);
    // And through the index of that column.
    const plan = await planOf(query.sql, query.params);
    expect(plan).not.toContain("Seq Scan");
  });

  it("dentro de un bloque opcional, igual", async () => {
    const query = prepare(
      `select id from ${TABLE} where true [[ and id in ({{ids}}) ]]`,
      [{ ...list("ids", "number"), required: false }],
      { ids: [42] },
    );
    expect(await planOf(query.sql, query.params)).toContain("pedidos_pkey");
    expect(await rowsOf(query.sql, query.params)).toEqual([[42]]);
  });

  it("con el tipo en la marca habría sido al revés: por eso la lista no lo lleva", async () => {
    // What the engine would write if it treated a list like a single number. A list's declaration
    // has no "integer": it would always travel as decimal.
    const params: QueryParam[] = [7, 8, 9].map((n, index) => ({
      name: `p${index + 1}`,
      type: "decimal",
      value: String(n),
    }));
    const typed = params.map((param, index) => placeholder(dialect, index + 1, param)).join(", ");
    expect(typed).toBe("CAST($1 AS numeric), CAST($2 AS numeric), CAST($3 AS numeric)");
    // Against the integer column, the database converts the column and does not use its index.
    const plan = await planOf(`select id from ${TABLE} where id in (${typed})`, params);
    expect(plan).toContain("Seq Scan");
    // Against the text one, it fails.
    await expect(
      rowsOf(`select id from ${TABLE} where codigo in (${typed})`, params),
    ).rejects.toThrow(/operator does not exist: text = numeric/);
  });
});
