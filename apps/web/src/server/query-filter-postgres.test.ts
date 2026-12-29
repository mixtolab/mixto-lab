/**
 * The read-only filter compared with a real Postgres (review of task 26 of F1, ADR 0066): what the
 * database reads as a second statement, or as a `select ... into`, the filter cannot read as part
 * of a text.
 *
 * The case is the text with escapes that goes on in the next line. After `E'x'`, Postgres reads the
 * quoted chunk of the next line with the same escapes: in `'\''` the backslash escapes the quote,
 * even though in a loose text it is just another character. Each case is run first in the database,
 * with an account that writes and outside a read-only transaction, to check that it really writes:
 * that way the test does not depend on what someone believes Postgres reads. The filter is a net
 * (the guarantee is the credential and the read-only session), but a net with that hole is not the
 * one it promises. The data is made up.
 */
import { POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { POSTGRES_STORE_DIALECT } from "@mixto/platform";
import { readOnlyProblems } from "@mixto/query";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SCHEMA = "filtro_de_prueba";
const TABLE = `${SCHEMA}.pedidos`;
const COPY = `${SCHEMA}.copia`;

/** A text with escapes that goes on in the next line, and another that ends in a backslash. */
const HEAD = "select E'x'\n'\\'' as a, 'a\\' as b";

const CASES: readonly (readonly [what: string, sql: string])[] = [
  ["una segunda sentencia que borra", `${HEAD}; delete from ${TABLE} --'`],
  ["un select que crea una tabla", `${HEAD} into ${COPY}`],
  [
    "con un comentario de línea entre los dos trozos",
    `${HEAD.replace("\n", " -- nota\n")} into ${COPY}`,
  ],
  [
    "con un retorno de carro en vez de un salto de línea",
    `${HEAD.replace("\n", "\r")} into ${COPY}`,
  ],
  ["con el texto en tres trozos", `${HEAD.replace("\n", "\n'y'\n")} into ${COPY}`],
  ["con la e minúscula", `${HEAD.replace("E'", "e'")} into ${COPY}`],
];

let t: TestDatabase;

beforeAll(async () => {
  t = await createTestDatabase();
  await t.db.$client.query(
    `create schema ${SCHEMA};
     create table ${TABLE} (id integer primary key);
     insert into ${TABLE} values (1), (2), (3)`,
  );
});

afterAll(async () => {
  await t?.drop();
});

/**
 * Runs the query as the database would read it without any barrier, and says whether it wrote. It
 * leaves nothing.
 */
async function writesInPostgres(sql: string): Promise<boolean> {
  const client = await t.db.$client.connect();
  try {
    // Like the connector session and the store's: the backslash is just another character.
    await client.query("begin; set local standard_conforming_strings = on");
    await client.query(sql);
    const { rows } = await client.query<{ left: string; copy: string | null }>(
      `select (select count(*) from ${TABLE}) as left, to_regclass('${COPY}') as copy`,
    );
    return rows[0]?.left !== "3" || rows[0]?.copy !== null;
  } finally {
    await client.query("rollback");
    client.release();
  }
}

describe("un texto con escapes que sigue en la línea siguiente, contra Postgres", () => {
  for (const [what, sql] of CASES) {
    it(`${what}: Postgres escribe, y el filtro lo rechaza`, async () => {
      expect(await writesInPostgres(sql)).toBe(true);
      for (const dialect of [POSTGRES_MANIFEST.dialect, POSTGRES_STORE_DIALECT]) {
        const problems = readOnlyProblems(sql, dialect).map((problem) => problem.problem);
        expect(problems.length, dialect.name).toBeGreaterThan(0);
        expect(
          problems.some((problem) => problem === "write_word" || problem === "multiple_statements"),
        ).toBe(true);
      }
    });
  }

  it("el mismo texto, sin nada que escriba, sigue pasando y Postgres lo lee igual", async () => {
    const sql = `select E'x'\n'y' as a, 'b' as c from ${TABLE} where id = 1`;
    const { rows } = await t.db.$client.query<{ a: string; c: string }>(sql);
    expect(rows).toEqual([{ a: "xy", c: "b" }]);
    expect(readOnlyProblems(sql, POSTGRES_MANIFEST.dialect)).toEqual([]);
    expect(readOnlyProblems(sql, POSTGRES_STORE_DIALECT)).toEqual([]);
  });
});
