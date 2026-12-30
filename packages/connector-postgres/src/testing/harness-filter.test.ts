/**
 * The `activeWork()` filter (`CONNECTOR_WORK`) on rows with the shape of `pg_stat_activity`,
 * without waiting for the server to start any process. That way what cannot be provoked at the hour
 * one wants is checked, like autovacuum: its launcher decides when it visits a database. The shape
 * of its rows is the one the test Postgres 16 shows: `backend_type` is `autovacuum worker` (or
 * `autovacuum launcher`) and has no account.
 */

import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { CONNECTOR_WORK } from "./harness";

const BASE = "mxc_base_de_la_fuente";
const ROLES = ["mxc_lectora_x", "mxc_editora_x", "mxc_parcial_x", "mxc_sinpermiso_x"];

let server: Client;

beforeAll(async () => {
  server = new Client({ connectionString: process.env.TEST_DATABASE_URL ?? "" });
  await server.connect();
});

afterAll(async () => {
  await server?.end().catch(() => {});
});

/** How many of these rows the filter counts, as if they were those of `pg_stat_activity`. */
async function counted(rows: [string, string, string, string | null][]): Promise<number> {
  const values = rows
    .map((_, i) => `($${3 + i * 4}, $${4 + i * 4}, $${5 + i * 4}, $${6 + i * 4})`)
    .join(", ");
  const { rows: result } = await server.query<{ n: number }>(
    `select count(*)::int as n
       from (values ${values}) as activity(datname, state, backend_type, usename)
      where ${CONNECTOR_WORK}`,
    [BASE, ROLES, ...rows.flat()],
  );
  return result[0]?.n ?? 0;
}

it("no cuenta el autovacuum que corre en la base de la fuente", async () => {
  expect(
    await counted([
      [BASE, "active", "autovacuum worker", null],
      [BASE, "active", "autovacuum launcher", null],
    ]),
  ).toBe(0);
});

it("cuenta las consultas que corren con las cuentas de la fuente, y nada más", async () => {
  expect(
    await counted([
      [BASE, "active", "client backend", "mxc_lectora_x"],
      [BASE, "active", "client backend", "mxc_editora_x"],
      [BASE, "active", "autovacuum worker", null],
      [BASE, "active", "parallel worker", "mxc_lectora_x"],
      [BASE, "active", "client backend", "postgres"],
      [BASE, "idle", "client backend", "mxc_lectora_x"],
      [BASE, "idle in transaction", "client backend", "mxc_parcial_x"],
      ["otra_base", "active", "client backend", "mxc_lectora_x"],
    ]),
  ).toBe(2);
});
