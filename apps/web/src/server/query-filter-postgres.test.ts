/**
 * El filtro de solo lectura comparado con un Postgres de verdad (revisión de la tarea 26 de F1,
 * ADR 0066): lo que la base lee como una segunda sentencia, o como un `select ... into`, el
 * filtro no lo puede leer como parte de un texto.
 *
 * El caso es el texto con escapes que sigue en la línea siguiente. Detrás de `E'x'`, Postgres lee
 * el trozo entre comillas de la línea siguiente con los mismos escapes: en `'\''` la barra escapa
 * la comilla, aunque en un texto suelto sea un carácter más. Cada caso se corre primero en la
 * base, con una cuenta que escribe y fuera de una transacción de solo lectura, para comprobar que
 * de verdad escribe: así la prueba no depende de lo que alguien crea que lee Postgres. El filtro
 * es una red (la garantía es la credencial y la sesión de solo lectura), pero una red con ese
 * hoyo no es la que promete. Los datos son inventados.
 */
import { POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { POSTGRES_STORE_DIALECT } from "@mixto/platform";
import { readOnlyProblems } from "@mixto/query";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SCHEMA = "filtro_de_prueba";
const TABLE = `${SCHEMA}.pedidos`;
const COPY = `${SCHEMA}.copia`;

/** Un texto con escapes que sigue en la línea siguiente, y otro que termina en barra invertida. */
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

/** Corre la consulta como la leería la base sin ninguna barrera, y dice si escribió. No deja nada. */
async function writesInPostgres(sql: string): Promise<boolean> {
  const client = await t.db.$client.connect();
  try {
    // Como la sesión del conector y la del almacén: la barra invertida es un carácter más.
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
