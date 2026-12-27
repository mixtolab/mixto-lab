/**
 * Errores de consulta de verdad, contra Postgres, por la consola cambiada (ADR 0123). Una
 * contraseña y una llave inventadas viajan en los valores de cada consulta, y un error de la clase
 * 22 repite el valor recibido en su mensaje: nada de eso aparece en lo que se imprime. Lo que se
 * imprime sigue diciendo qué falló: la consulta sin valores y el código de Postgres.
 */
import { Console } from "node:console";
import { Writable } from "node:stream";
import { routeConsoleThroughLog } from "@mixto/core";
import { type SQL, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase } from "./test-database";

// Todo inventado.
const PASSWORD = "clave-inventada-de-la-consulta-5521";
const KEY = "llave-inventada-de-la-consulta-5522";

let t: TestDatabase;

beforeAll(async () => {
  t = await createTestDatabase({ migrate: false });
  await t.db.execute(sql`create table prueba_420 (id integer primary key, valor text unique)`);
  await t.db.execute(sql`insert into prueba_420 values (1, ${KEY})`);
});

afterAll(async () => {
  await t?.drop();
});

/** El error que lanza una consulta que falla. */
async function failure(query: SQL): Promise<unknown> {
  try {
    await t.db.execute(query);
  } catch (error) {
    return error;
  }
  throw new Error("la consulta no falló");
}

/** Lo que imprime una consola de Node cambiada cuando le pasan el error como lo pasa Next. */
function printed(error: unknown): Record<string, unknown> {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, done) {
      chunks.push(String(chunk));
      done();
    },
  });
  const target = new Console({ stdout: stream, stderr: stream });
  const restore = routeConsoleThroughLog(target);
  try {
    target.error("⨯", error);
  } finally {
    restore();
  }
  const written = chunks.join("");
  expect(written).not.toContain(PASSWORD);
  expect(written).not.toContain(KEY);
  expect(written).not.toContain("params");
  const lines = written.split("\n").filter((line) => line !== "");
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] ?? "") as Record<string, unknown>;
}

describe("un error de consulta de verdad se imprime sin sus valores", () => {
  it("sin la consola cambiada, el error lleva la contraseña y la llave: lo que se tapa", async () => {
    const error = await failure(sql`select * from no_existe where a = ${PASSWORD} and b = ${KEY}`);
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).message)).toContain(PASSWORD);
    expect(Reflect.get(error as Error, "params")).toEqual([PASSWORD, KEY]);
  });

  it("clase 42 (fuera de la lista): la tabla que no existe, con los valores en la consulta", async () => {
    const error = await failure(sql`select * from no_existe where a = ${PASSWORD} and b = ${KEY}`);
    expect(printed(error)).toMatchObject({
      level: "error",
      msg: "console.error",
      args: [
        {
          message: "Failed query: select * from no_existe where a = $1 and b = $2",
          cause: { code: "42P01", message: "[redacted]", routine: "parserOpenTable" },
        },
      ],
    });
  });

  it("clase 22 (fuera de la lista): la conversión que repite el valor en su mensaje", async () => {
    const error = await failure(sql`select ${KEY}::uuid, ${PASSWORD}::text`);
    // Postgres repite el valor en el mensaje: sin la lista cerrada, saldría.
    expect(String(Reflect.get((error as Error).cause as Error, "message"))).toContain(KEY);
    expect(printed(error)).toMatchObject({
      args: [{ cause: { code: "22P02", message: "[redacted]", routine: "string_to_uuid" } }],
    });
  });

  it("clase 42 por un valor: la búsqueda de texto mal escrita repite lo que recibió", async () => {
    const error = await failure(sql`select to_tsquery(${`a & & ${PASSWORD}`})`);
    expect(String(Reflect.get((error as Error).cause as Error, "message"))).toContain(PASSWORD);
    expect(printed(error)).toMatchObject({
      args: [{ cause: { code: "42601", message: "[redacted]" } }],
    });
  });

  it("clase 23 (en la lista): el mensaje nombra la restricción; la llave repetida no sale", async () => {
    const error = await failure(sql`insert into prueba_420 values (2, ${KEY})`);
    // El valor repetido viaja en `detail`, que no se escribe.
    expect(String(Reflect.get((error as Error).cause as Error, "detail"))).toContain(KEY);
    expect(printed(error)).toMatchObject({
      args: [
        {
          message: "Failed query: insert into prueba_420 values (2, $1)",
          cause: {
            code: "23505",
            message: 'duplicate key value violates unique constraint "prueba_420_valor_key"',
            constraint: "prueba_420_valor_key",
            table: "prueba_420",
          },
        },
      ],
    });
  });

  it("clase 57 (en la lista): el plazo de la sentencia, con la contraseña en la consulta", async () => {
    // `pg_sleep(30)` no termina antes del plazo de 50 ms: el corte no depende de la máquina.
    const error = await t.db
      .transaction(async (tx) => {
        await tx.execute(sql`set local statement_timeout = 50`);
        await tx.execute(sql`select pg_sleep(30), ${PASSWORD}::text`);
      })
      .then(
        () => {
          throw new Error("la consulta no falló");
        },
        (caught: unknown) => caught,
      );
    expect(printed(error)).toMatchObject({
      args: [
        {
          cause: { code: "57014", message: "canceling statement due to statement timeout" },
        },
      ],
    });
  });

  // Revisión (ADR 0123, "Cambios de la revisión").

  it("un valor con forma de paso de traza no saca por la traza la contraseña que le sigue", async () => {
    // El primer valor es un texto libre de varias líneas; el segundo, el secreto. `printed`
    // comprueba que la contraseña no aparece en nada de lo que se imprime, la traza incluida.
    const error = await failure(
      sql`select * from no_existe where a = ${"x\n    at y"} and b = ${PASSWORD}`,
    );
    expect(String((error as Error).stack)).toContain(PASSWORD);
    const [logged] = printed(error).args as [{ message: string; stack: string }];
    expect(logged.message).toBe("Failed query: select * from no_existe where a = $1 and b = $2");
    expect(logged.stack.startsWith(`${(error as Error).name}: ${logged.message}\n    at `)).toBe(
      true,
    );
    expect(logged.stack).not.toContain("at y");
  });

  it("clase 22 con un valor de varias líneas: la traza de la causa tampoco lo repite", async () => {
    const error = await failure(sql`select ${`x\n    at ${KEY}`}::uuid`);
    const cause = (error as Error).cause as Error;
    expect(String(cause.stack)).toContain(KEY);
    const [logged] = printed(error).args as [{ cause: { message: string; stack: string } }];
    expect(logged.cause).toMatchObject({ code: "22P02", message: "[redacted]" });
    expect(logged.cause.stack).toMatch(/^error: \[redacted\]\n {4}at /);
  });

  it("un RAISE con un código de la lista (23505) repite lo recibido: su texto no se escribe", async () => {
    await t.db.execute(sql`
      create function prueba_420_repite(v text) returns void language plpgsql as $$
      begin
        raise exception 'repetido: %', v using errcode = 'unique_violation', constraint = 'x_key';
      end $$`);
    const error = await failure(sql`select prueba_420_repite(${KEY})`);
    const cause = (error as Error).cause as Error;
    expect(cause.message).toBe(`repetido: ${KEY}`);
    expect(printed(error)).toMatchObject({
      args: [
        {
          message: "Failed query: select prueba_420_repite($1)",
          cause: {
            code: "23505",
            message: "[redacted]",
            routine: "exec_stmt_raise",
            constraint: "x_key",
          },
        },
      ],
    });
  });
});
