/**
 * Qué cuenta `activeWork()` del arnés de Postgres, contra un servidor de verdad. La suite y
 * las pruebas del conector la usan para saber si cancelar soltó el trabajo en el servidor, así que
 * tiene que contar lo que corre el conector y nada más. En la base de la prueba hay otros procesos
 * `active`: los del servidor (el autovacuum, los trabajadores de una consulta en paralelo) y los de
 * la cuenta que administra la prueba.
 *
 * El autovacuum no se fuerza aquí: cuándo visita una base lo decide su lanzador, y con la suite
 * entera hay decenas de bases esperando a pocos trabajadores. El proceso del servidor que la prueba
 * controla es un trabajador de consulta en paralelo, que `debug_parallel_query` arranca siempre que
 * haya uno libre. Que el filtro deje fuera una fila con la forma del autovacuum lo comprueba
 * `harness-filter.test.ts`, sin esperar a nadie.
 */

import { type ConformanceSource, conformanceFixture } from "@mixto/connectors/conformance";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { postgresHarness } from "./harness";

let source: ConformanceSource;
/** Quien administra el servidor de prueba, en la base `postgres`: mira y corta procesos. */
let admin: Client;
/** Clientes que abrió cada prueba, para cerrarlos al final aunque falle. */
const opened: Client[] = [];
/** Los procesos del servidor que dejó corriendo cada prueba, para cortarlos al final. */
const running: number[] = [];

const database = () => String(source.config.database);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  source = await postgresHarness().start(conformanceFixture());
  admin = new Client({ connectionString: process.env.TEST_DATABASE_URL ?? "" });
  await admin.connect();
}, 60_000);

afterEach(async () => {
  await admin.query("select pg_terminate_backend(pid) from unnest($1::int4[]) as pid", [
    running.splice(0),
  ]);
  for (const client of opened.splice(0)) await client.end().catch(() => {});
});

afterAll(async () => {
  await admin?.end().catch(() => {});
  await source?.stop();
});

/**
 * Espera a que la base tenga un proceso `active` que cumpla `where` y da su pid. La espera es solo
 * lo que tarda en arrancar una consulta que la prueba acaba de mandar.
 */
async function waitForActive(where: string, params: unknown[]): Promise<number> {
  for (let tries = 0; tries < 100; tries += 1) {
    const { rows } = await admin.query<{ pid: number }>(
      `select pid from pg_stat_activity where datname = $1 and state = 'active' and ${where}`,
      [database(), ...params],
    );
    const pid = rows[0]?.pid;
    if (pid !== undefined) {
      running.push(pid);
      return pid;
    }
    await pause(50);
  }
  throw new Error(`nothing active in ${database()} matched ${where}`);
}

/** Abre una conexión a la base de la prueba con la cuenta `user` (de la fuente o la que administra). */
async function connect(user: string, password: string): Promise<Client> {
  const client = new Client({
    host: String(source.config.host),
    port: Number(source.config.port),
    database: database(),
    user,
    password,
  });
  opened.push(client);
  // Al cortarla, el cliente avisa el error de la conexión: es lo esperado.
  client.on("error", () => {});
  await client.connect();
  return client;
}

/** Deja corriendo una pausa larga con la cuenta `user` de la fuente; da el pid de su proceso. */
async function sleeper(user: string): Promise<number> {
  const client = await connect(user, String(source.config.password));
  client.query("select pg_sleep(30)").catch(() => {});
  return waitForActive("usename = $2 and wait_event = 'PgSleep'", [user]);
}

describe("activeWork() del arnés de Postgres", () => {
  it("cuenta una consulta de la cuenta lectora que corre", async () => {
    await sleeper(String(source.config.user));
    expect(await source.activeWork?.()).toBe(1);
  });

  it("cuenta también las consultas de las otras cuentas de la fuente", async () => {
    await sleeper(String(source.writer?.user));
    await sleeper(String(source.partialWriter?.user));
    expect(await source.activeWork?.()).toBe(2);
  });

  it("no cuenta el trabajador del servidor de una consulta en paralelo: es la misma consulta", async () => {
    const reader = String(source.config.user);
    const client = await connect(reader, String(source.config.password));
    // Con esto el servidor corre la consulta en un trabajador aparte, si hay uno libre.
    await client.query("set debug_parallel_query = on");
    client.query("select pg_sleep(30)").catch(() => {});
    await waitForActive("backend_type = 'client backend' and usename = $2", [reader]);
    const worker = await waitForActive("backend_type = 'parallel worker' and usename = $2", [
      reader,
    ]);
    const counted = await source.activeWork?.();
    // El trabajador seguía corriendo después de contar: el conteo lo tuvo delante.
    const { rows } = await admin.query("select 1 from pg_stat_activity where pid = $1", [worker]);
    expect(rows).toHaveLength(1);
    expect(counted).toBe(1);
  });

  it("no cuenta lo que corre la cuenta que administra la prueba", async () => {
    const url = new URL(process.env.TEST_DATABASE_URL ?? "");
    const owner = await connect(decodeURIComponent(url.username), decodeURIComponent(url.password));
    owner.query("select pg_sleep(30)").catch(() => {});
    await waitForActive("usename = $2 and wait_event = 'PgSleep'", [
      decodeURIComponent(url.username),
    ]);
    await sleeper(String(source.config.user));
    expect(await source.activeWork?.()).toBe(1);
  });
});
