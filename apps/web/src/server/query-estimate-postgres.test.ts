/**
 * Estimating against a real Postgres (review of task 30, ADR 0090): the engine, the Postgres
 * connector and its `explain`. What matters here is what the in-memory source does not let one see:
 *
 * - The Postgres estimate comes from the rows the plan calculates (rows by width) and changes with
 *   the values. With a row filter in between, that number would say how many rows there are of what
 *   the person does not see: it is not delivered to them.
 * - `explain` does not execute the query, but the planner does evaluate a function declared
 *   immutable. It does so inside the read-only transaction and with the estimation deadline.
 *
 * The data is made up.
 */
import { randomBytes } from "node:crypto";
import { createPostgresConnector, POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { createReaderAccount, type ReaderAccount } from "@mixto/connector-postgres/testing";
import { createConnectorRegistry } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import {
  type Actor,
  createLogger,
  createSecretBox,
  type DatasetParameter,
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import type { Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, saveVersion } from "./datasets";
import { estimateQuery, fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const LIMITS = {
  maxRows: 1000,
  timeoutMs: 10_000,
  maxResultBytes: 1024 * 1024,
  maxBytesRead: 10 ** 9,
};
const SCHEMA = "estimar_de_verdad";
const CLIENT: DatasetParameter = {
  name: "cliente",
  label: null,
  required: true,
  type: "text",
  default: null,
  validation: { minLength: null, maxLength: null },
};

let t: TestDatabase;
let db: Database;
let deps: QueryRunDeps;
let workspaceId: string;
let ana: Actor;
let beto: Actor;
/** Editor without any value on the attribute: receives no row. */
let caro: Actor;
let connectionId: string;
let datasetId: string;

/** The account the connector queries with. */
let reader: ReaderAccount;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  reader = await createReaderAccount(t.url);
  // Two customers of the south, one huge and one small, and one of the north. Beto only sees the
  // north.
  await db.$client.query(
    `create schema ${SCHEMA};
     create table ${SCHEMA}.ventas (id integer primary key, region text not null, cliente text not null, monto integer not null);
     insert into ${SCHEMA}.ventas
       select g, case when g <= 19000 then 'sur' else 'norte' end,
              case when g <= 18000 then 'Almacén Grande' when g <= 19000 then 'Kiosco Chico' else 'Tienda Norte' end, g
       from generate_series(1, 20000) g;
     analyze ${SCHEMA}.ventas;
     create table ${SCHEMA}.huella (n integer);
     create function ${SCHEMA}.deja_huella() returns integer language plpgsql immutable as
       $f$ begin insert into ${SCHEMA}.huella values (1); return 1; end $f$;
     create function ${SCHEMA}.se_demora() returns integer language plpgsql immutable as
       $f$ begin perform pg_sleep(20); return 1; end $f$`,
  );
  deps = {
    db,
    box,
    registry: (() => {
      const registry = createConnectorRegistry();
      registry.register(createPostgresConnector());
      return registry;
    })(),
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    logger: createLogger({ level: "error", sink: () => undefined }),
    limits: LIMITS,
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  caro = await person("caro", "editor");
  const url = new URL(t.url);
  connectionId = (
    await createConnection(roomy(deps), ana, {
      workspaceId,
      name: "Ventas",
      connectorId: POSTGRES_MANIFEST.id,
      config: {
        host: url.hostname,
        port: Number(url.port || 5432),
        database: url.pathname.slice(1),
        user: reader.user,
        password: reader.password,
        sslMode: "disable",
      },
    })
  ).id;
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId,
    name: "Ventas por cliente",
    query: `select id, region, cliente, monto from ${SCHEMA}.ventas where cliente = {{cliente}}`,
    definition: { parameters: [CLIENT], columns: [], references: [], summaryOf: null },
  });
  datasetId = created.id;
  await saveVersion({ db }, ana, { workspaceId, datasetId, publish: true });
  const regionId = (
    await createUserAttribute({ db }, ana, { workspaceId, key: "region", type: "text" })
  ).id;
  const grant = (userId: string, values: readonly string[] | "all") =>
    setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: regionId,
      subject: { userId },
      grant: values === "all" ? { all: true } : { all: false, values },
    });
  await grant(ana.userId, "all");
  await grant(beto.userId, ["norte"]);
  await setDatasetAccess({ db }, ana, {
    workspaceId,
    datasetId,
    rows: [{ column: "region", attributeId: regionId }],
    columns: [],
  });
});

afterAll(async () => {
  await t?.drop();
  await reader?.drop();
});

const published = (cliente: string, limits?: { maxBytesRead: number }) => ({
  target: { kind: "dataset" as const, datasetId, source: "published" as const },
  params: { cliente },
  ...(limits ? { limits } : {}),
});

const adHoc = (text: string, limits?: { timeoutMs: number }) => ({
  target: { kind: "ad_hoc" as const, connectionId, text, parameters: [] },
  params: {},
  ...(limits ? { limits } : {}),
});

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return error;
  }
  throw new Error("expected an error");
}

describe("estimar con un filtro de filas de por medio, contra Postgres", () => {
  it("quien ve todas las filas recibe el número, y el número cambia con el valor", async () => {
    const big = await estimateQuery(deps, ana, workspaceId, published("Almacén Grande"));
    const small = await estimateQuery(deps, ana, workspaceId, published("Kiosco Chico"));
    if (big.kind !== "estimated" || small.kind !== "estimated") throw new Error("estimate");
    expect(big.withheld).toBe(false);
    // It is what makes the number delicate: it says how many rows there are of each customer.
    expect(big.bytesRead).toBeGreaterThan((small.bytesRead ?? 0) * 5);
  });

  it("quien no ve las filas de un cliente no averigua cuántas son: no recibe el número", async () => {
    const big = await estimateQuery(deps, beto, workspaceId, published("Almacén Grande"));
    const small = await estimateQuery(deps, beto, workspaceId, published("Kiosco Chico"));
    const own = await estimateQuery(deps, beto, workspaceId, published("Tienda Norte"));
    for (const told of [big, small, own]) {
      expect(told).toMatchObject({
        kind: "estimated",
        bytesRead: null,
        rows: null,
        withheld: true,
        overLimit: false,
        overConfirm: false,
      });
    }
    // The three responses are the same: nothing in them depends on what they do not see.
    expect(big).toEqual(small);
    expect(big).toEqual(own);
    // And of those rows they receive none on executing.
    const ran = await runQuery(deps, beto, workspaceId, {
      ...published("Almacén Grande"),
      origin: "editor",
    });
    expect(ran.rows).toHaveLength(0);
  });

  it("bajar el tope de lectura en la petición no deja recuperar el número de a poco", async () => {
    // With the number in view, `overLimit` against a chosen cap is a yes-or-no question about the
    // number: some twenty questions give it whole.
    for (const maxBytesRead of [1, 1000, 100_000]) {
      const told = await estimateQuery(
        deps,
        beto,
        workspaceId,
        published("Almacén Grande", { maxBytesRead }),
      );
      expect(told).toMatchObject({
        withheld: true,
        overLimit: false,
        maxBytesRead: LIMITS.maxBytesRead,
      });
    }
    // To whoever sees all rows the request cap still applies.
    const whole = await estimateQuery(
      deps,
      ana,
      workspaceId,
      published("Almacén Grande", { maxBytesRead: 1000 }),
    );
    expect(whole).toMatchObject({ withheld: false, overLimit: true, maxBytesRead: 1000 });
  });
});

describe("ejecutar con un filtro de filas de por medio, contra Postgres", () => {
  const outcomeOf = (actor: Actor, cliente: string, maxBytesRead: number) =>
    runQuery(deps, actor, workspaceId, {
      ...published(cliente, { maxBytesRead }),
      origin: "editor",
    }).then(
      (ran) => `ejecutó: ${ran.rows.length} filas`,
      (error: unknown) =>
        isAppError(error) ? `${error.code}: ${String(error.details.limit)}` : "otro error",
    );

  it("bajar el tope de lectura al ejecutar tampoco dice cuánto hay de lo que no ve", async () => {
    // Before, the requested cap cut according to the estimate from before the filter: 100,000
    // rejected the big southern customer and let the small one through. They were yes-or-no
    // questions about the number.
    for (const maxBytesRead of [1, 1000, 100_000, 1_000_000]) {
      expect(await outcomeOf(beto, "Almacén Grande", maxBytesRead)).toBe("ejecutó: 0 filas");
      expect(await outcomeOf(beto, "Kiosco Chico", maxBytesRead)).toBe("ejecutó: 0 filas");
    }
    // To whoever sees all rows the cap they ask still applies.
    expect(await outcomeOf(ana, "Almacén Grande", 100_000)).toBe("source_error: bytes_read");
    expect(await outcomeOf(ana, "Kiosco Chico", 100_000)).toBe("ejecutó: 1000 filas");
  });

  it("un tope pedido que no vale se rechaza igual, con filtro o sin él", async () => {
    expect(await outcomeOf(beto, "Tienda Norte", 0)).toBe("validation_failed: maxBytesRead");
    expect(await outcomeOf(ana, "Tienda Norte", 0)).toBe("validation_failed: maxBytesRead");
  });
});

describe("a quien no le llega ninguna fila, contra Postgres", () => {
  it("tampoco se le dice cuánto hay: ni al estimar, ni bajando el tope al estimar o al ejecutar", async () => {
    const big = await estimateQuery(deps, caro, workspaceId, published("Almacén Grande"));
    const small = await estimateQuery(deps, caro, workspaceId, published("Kiosco Chico"));
    expect(big).toMatchObject({ kind: "estimated", bytesRead: null, rows: null, withheld: true });
    expect(big).toEqual(small);
    for (const maxBytesRead of [1, 100_000]) {
      const lowered = { maxBytesRead };
      expect(
        await estimateQuery(deps, caro, workspaceId, published("Almacén Grande", lowered)),
      ).toMatchObject({ withheld: true, overLimit: false, maxBytesRead: LIMITS.maxBytesRead });
      const ran = await runQuery(deps, caro, workspaceId, {
        ...published("Almacén Grande", lowered),
        origin: "editor",
      });
      expect(ran.rows).toHaveLength(0);
    }
  });
});

describe("lo que el planificador evalúa al estimar, contra Postgres", () => {
  it("una función inmutable que escribe no deja nada: corre en solo lectura", async () => {
    const error = await failure(
      estimateQuery(
        deps,
        ana,
        workspaceId,
        adHoc(`select id from ${SCHEMA}.ventas where id = ${SCHEMA}.deja_huella()`),
      ),
    );
    expect(error.code).toBe("source_error");
    const { rows } = await db.$client.query(`select count(*)::int as n from ${SCHEMA}.huella`);
    expect(rows[0]?.n).toBe(0);
  });

  it("una función inmutable que se demora se corta en el plazo de quien estima", async () => {
    const started = performance.now();
    const error = await failure(
      estimateQuery(
        deps,
        ana,
        workspaceId,
        adHoc(`select id from ${SCHEMA}.ventas where id = ${SCHEMA}.se_demora()`, {
          timeoutMs: 400,
        }),
      ),
    );
    expect(error.code).toBe("source_error");
    expect(error.details).toMatchObject({ errorClass: "timeout" });
    // The function sleeps 20 seconds: it was cut, not waited for.
    expect(performance.now() - started).toBeLessThan(15_000);
    // And the source stopped working: it was asked to cut, and the query stops running long before
    // the 20 seconds it would last alone.
    const stillRunning = async () => {
      const { rows } = await db.$client.query(
        `select count(*)::int as n from pg_stat_activity
         where state = 'active' and query like '%se_demora%' and pid <> pg_backend_pid()`,
      );
      return Number(rows[0]?.n ?? 0);
    };
    const waited = performance.now();
    while ((await stillRunning()) > 0 && performance.now() - waited < 15_000) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(await stillRunning()).toBe(0);
  });
});
