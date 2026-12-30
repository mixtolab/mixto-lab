/**
 * A dataset published before the parameter placeholder carried its type (ADR 0066), run afterwards,
 * end to end: the engine, the Postgres connector and a real Postgres.
 *
 * "Before" is the same connector with its dialect without `parameterTypes`: it builds the query the
 * same as the previous engine, with the bare placeholder (`$1`). With that one it is published,
 * saving the columns the database delivered. "After" is the connector as it is. The data is made
 * up.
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

/** The Postgres connector as the previous engine built the query: the bare placeholder. */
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

/** The account the connector queries with. */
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

/** The time of the test clock: it is the value of `{{now}}`. */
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
    // What the database delivered with the previous engine: it took the loose parameter for a text.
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
    // It was published with those columns saved.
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

    // After the change: it runs all the same, and the column comes out with the declared type.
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
    // The database, with a zone that is not UTC (five hours behind). The connector session sets its
    // own on opening, so it should change nothing: with the database zone, the two queries below
    // would not find the row.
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
      // `{{now}}` (12:00 in UTC) against a clock time of 11:00. Read in the database zone, that
      // clock time would be 16:00 in UTC, and would not be earlier.
      const clock = `select id from ${SCHEMA}.momentos where reloj < {{now}}`;
      // A date against an instant of 02:00 in UTC of that day. In the database zone the day would
      // start at 05:00 in UTC, and the instant would be left out.
      const day = `select id from ${SCHEMA}.momentos where instante >= {{dia}}`;
      // The control: the same two comparisons in a session that does use the database zone do not
      // find the row. Without this, the test would pass even if the zone did not matter.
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
      // And what comes back is the same instant, not the time of another zone.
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
