/**
 * Un dataset publicado antes de que la marca de parámetro llevara su tipo (ADR 0066), corrido
 * después, de punta a punta: el motor, el conector de Postgres y un Postgres de verdad.
 *
 * "Antes" es el mismo conector con su dialecto sin `parameterTypes`: arma la consulta igual que
 * el motor anterior, con la marca sola (`$1`). Con esa se publica, guardando las columnas que
 * entregó la base. "Después" es el conector como está. Los datos son inventados.
 */
import { randomBytes } from "node:crypto";
import { createPostgresConnector, POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { createReaderAccount, type ReaderAccount } from "@mixto/connector-postgres/testing";
import { type AnyConnector, createConnectorRegistry } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import {
  type Actor,
  createLogger,
  createSecretBox,
  type DatasetParameter,
  emptyDatasetDefinition,
  OWNER_ROLE,
  plainColumn,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import type { Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConnection } from "./connections";
import { createDataset, type DatasetDeps, getDataset, saveVersion } from "./datasets";
import { fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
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

const SCHEMA = "antes_del_tipo";

const number = (name: string, integer: boolean): DatasetParameter => ({
  name,
  label: null,
  required: true,
  type: "number",
  default: null,
  validation: { min: null, max: null, integer },
});

/** El conector de Postgres como armaba la consulta el motor anterior: la marca sola. */
function connectorBefore(): AnyConnector {
  const now = createPostgresConnector();
  const { parameterTypes: _types, ...dialect } = POSTGRES_MANIFEST.dialect;
  return { ...now, manifest: { ...POSTGRES_MANIFEST, dialect } } as unknown as AnyConnector;
}

function registryOf(connector: AnyConnector) {
  const registry = createConnectorRegistry();
  registry.register(connector);
  return registry;
}

let t: TestDatabase;
let db: Database;
let before: QueryRunDeps;
let after: QueryRunDeps;
let workspaceId: string;
let ana: Actor;
let connectionId: string;

/** La cuenta con que consulta el conector. */
let reader: ReaderAccount;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  reader = await createReaderAccount(t.url);
  await db.$client.query(
    `create schema ${SCHEMA};
     create table ${SCHEMA}.pedidos (id integer primary key, cliente text not null);
     insert into ${SCHEMA}.pedidos values (1, 'Ana'), (2, 'Beto'), (3, 'Cora');
     create table ${SCHEMA}.momentos (id integer primary key, reloj timestamp, instante timestamptz);
     insert into ${SCHEMA}.momentos values (1, '2031-06-04 11:00:00', '2031-06-04T02:00:00Z')`,
  );
  const base = {
    db,
    box,
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    logger: createLogger({ level: "error", sink: () => undefined }),
    limits: LIMITS,
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
    now: () => NOW,
  };
  before = { ...base, registry: registryOf(connectorBefore()) };
  after = { ...base, registry: registryOf(createPostgresConnector()) };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const user = await insertUser(db, `ana-${uuidv7()}@ejemplo.test`, "Ana");
  ana = await addMember(db, workspaceId, user.id, OWNER_ROLE);
  const url = new URL(t.url);
  connectionId = (
    await createConnection(roomy(after), ana, {
      workspaceId,
      name: "Pedidos",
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
});

afterAll(async () => {
  await t?.drop();
  await reader?.drop();
});

const PARAMETERS = [number("n", true)];

/** La hora del reloj de las pruebas: es el valor de `{{now}}`. */
const NOW = new Date("2031-06-04T12:00:00Z");

const DAY: DatasetParameter = {
  name: "dia",
  label: null,
  required: true,
  type: "date",
  default: null,
  validation: { min: null, max: null },
};

describe("un dataset publicado antes de que la marca llevara su tipo", () => {
  it("la columna que repite un parámetro cambia de tipo, y queda el aviso de cambio de esquema", async () => {
    const query = `select id, cliente, {{n}} as n from ${SCHEMA}.pedidos where id <= {{n}} order by id`;
    // Lo que entregaba la base con el motor anterior: tomaba el parámetro suelto por un texto.
    const measured = await runQuery(before, ana, workspaceId, {
      target: { kind: "ad_hoc", connectionId, text: query, parameters: PARAMETERS },
      params: { n: 2 },
      origin: "editor",
    });
    expect(measured.columns.map((c) => [c.name, c.type])).toEqual([
      ["id", "integer"],
      ["cliente", "text"],
      ["n", "text"],
    ]);
    expect(measured.rows).toEqual([
      [1, "Ana", "2"],
      [2, "Beto", "2"],
    ]);
    // Se publicó con esas columnas guardadas.
    const datasetDeps: DatasetDeps = { db, registry: after.registry };
    const d = await createDataset(datasetDeps, ana, {
      workspaceId,
      connectionId,
      name: `Pedidos ${uuidv7().slice(-6)}`,
      query,
      definition: {
        ...emptyDatasetDefinition(),
        parameters: PARAMETERS,
        columns: measured.columns.map((c) => plainColumn(c.name, c.type)),
      },
    });
    const target = { workspaceId, datasetId: d.id };
    await saveVersion(datasetDeps, ana, { ...target, publish: true });
    expect((await getDataset(datasetDeps, ana, target)).schemaChange).toBeNull();

    // Después del cambio: corre igual, y la columna sale con el tipo declarado.
    const result = await runQuery(after, ana, workspaceId, {
      target: { kind: "dataset", datasetId: target.datasetId, source: "published" },
      params: { n: 2 },
      origin: "editor",
    });
    expect(result.columns.map((c) => [c.name, c.type])).toEqual([
      ["id", "integer"],
      ["cliente", "text"],
      ["n", "integer"],
    ]);
    expect(result.rows).toEqual([
      [1, "Ana", 2],
      [2, "Beto", 2],
    ]);
    const change = (await getDataset(datasetDeps, ana, target)).schemaChange;
    expect(change?.changes).toEqual([
      { kind: "retyped", column: "n", from: "text", to: "integer" },
    ]);
  });
});

describe("una fecha y un instante con su tipo en la marca", () => {
  it("no toman la zona horaria del servidor: se leen igual que antes", async () => {
    // La base, con una zona que no es UTC (cinco horas detrás). La sesión del conector fija la
    // suya al abrirse, así que no debería cambiar nada: con la zona de la base, las dos
    // consultas de abajo no encontrarían la fila.
    const database = new URL(t.url).pathname.slice(1);
    await db.$client.query(`alter database "${database}" set timezone = 'Etc/GMT+5'`);
    try {
      const idsOf = async (deps: QueryRunDeps, text: string, parameters: DatasetParameter[]) => {
        const result = await runQuery(deps, ana, workspaceId, {
          target: { kind: "ad_hoc", connectionId, text, parameters },
          params: parameters.length > 0 ? { dia: "2031-06-04" } : {},
          origin: "editor",
        });
        return result.rows.map((row) => row[0]);
      };
      // `{{now}}` (las 12:00 en UTC) contra una hora de reloj de las 11:00. Leída en la zona de
      // la base, esa hora de reloj serían las 16:00 en UTC, y no sería anterior.
      const clock = `select id from ${SCHEMA}.momentos where reloj < {{now}}`;
      // Una fecha contra un instante de las 02:00 en UTC de ese día. En la zona de la base el
      // día empezaría a las 05:00 en UTC, y el instante quedaría fuera.
      const day = `select id from ${SCHEMA}.momentos where instante >= {{dia}}`;
      // El control: las mismas dos comparaciones en una sesión que sí usa la zona de la base no
      // encuentran la fila. Sin esto, la prueba pasaría aunque la zona no importara.
      const client = await db.$client.connect();
      try {
        await client.query("begin; set local timezone = 'Etc/GMT+5'");
        const { rows } = await client.query(
          `select
             (select count(*) from ${SCHEMA}.momentos
               where reloj < cast('2031-06-04T12:00:00Z' as timestamptz)) as reloj,
             (select count(*) from ${SCHEMA}.momentos
               where instante >= cast('2031-06-04' as date)) as dia`,
        );
        expect(rows).toEqual([{ reloj: "0", dia: "0" }]);
      } finally {
        await client.query("rollback");
        client.release();
      }
      for (const deps of [before, after]) {
        expect(await idsOf(deps, clock, [])).toEqual([1]);
        expect(await idsOf(deps, day, [DAY])).toEqual([1]);
      }
      // Y lo que vuelve es el mismo instante, no la hora de otra zona.
      const echoed = await runQuery(after, ana, workspaceId, {
        target: {
          kind: "ad_hoc",
          connectionId,
          text: "select {{now}} as ahora, {{dia}} as dia",
          parameters: [DAY],
        },
        params: { dia: "2031-06-04" },
        origin: "editor",
      });
      expect(echoed.columns.map((c) => [c.name, c.type])).toEqual([
        ["ahora", "datetime"],
        ["dia", "date"],
      ]);
      expect(echoed.rows).toEqual([["2031-06-04T12:00:00Z", "2031-06-04"]]);
    } finally {
      await db.$client.query(`alter database "${database}" reset timezone`);
    }
  });
});
