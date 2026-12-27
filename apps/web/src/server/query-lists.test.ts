/**
 * Una lista va sin tipo en la marca (decisión del equipo del 20-nov-2026, ADR 0066). Aquí se
 * comprueba de punta a punta, con el motor de verdad y un Postgres de verdad: la consulta la arma
 * `prepareQuery` con el dialecto del conector de Postgres, y la base dice qué hace con ella.
 *
 * Las dos cosas que tienen que seguir como estaban:
 * - `id in ({{ids}})` sobre una columna entera usa su índice;
 * - `codigo in ({{ids}})` sobre una columna de texto funciona.
 *
 * Los valores viajan como texto, igual que los manda el conector. Los datos son inventados.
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

/** Arma la consulta como la arma el motor para una conexión de Postgres. */
function prepare(text: string, declarations: DatasetParameter[], input: unknown): PreparedQuery {
  return prepareQuery({ text, declarations, input, context: CONTEXT, dialect });
}

/** Los valores como texto, que es como el conector se los manda a la base. */
const textsOf = (params: readonly QueryParam[]) =>
  params.map(({ value }) => (value === null ? null : String(value)));

async function rowsOf(sql: string, params: readonly QueryParam[]): Promise<unknown[][]> {
  const result = await t.db.$client.query({ text: sql, values: textsOf(params), rowMode: "array" });
  return result.rows as unknown[][];
}

/** El plan de la base para la consulta, con sus valores. */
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
    // Y por el índice de esa columna.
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
    // Lo que el motor escribiría si tratara una lista como a un número suelto. La declaración
    // de una lista no tiene "entero": viajaría siempre como decimal.
    const params: QueryParam[] = [7, 8, 9].map((n, index) => ({
      name: `p${index + 1}`,
      type: "decimal",
      value: String(n),
    }));
    const typed = params.map((param, index) => placeholder(dialect, index + 1, param)).join(", ");
    expect(typed).toBe("CAST($1 AS numeric), CAST($2 AS numeric), CAST($3 AS numeric)");
    // Contra la columna entera, la base convierte la columna y no usa su índice.
    const plan = await planOf(`select id from ${TABLE} where id in (${typed})`, params);
    expect(plan).toContain("Seq Scan");
    // Contra la de texto, falla.
    await expect(
      rowsOf(`select id from ${TABLE} where codigo in (${typed})`, params),
    ).rejects.toThrow(/operator does not exist: text = numeric/);
  });
});
