/**
 * Cuando el lugar de una consulta no se puede soltar (la base falla justo ahí): quien pregunta
 * recibe lo mismo de siempre y el registro del servidor dice qué lugar quedó tomado hasta vencer.
 * La falla la pone la base de verdad, con un disparador que rechaza borrar un lugar en uso. Las
 * personas, fuentes y valores son inventados.
 */
import { randomBytes } from "node:crypto";
import { createConnectorRegistry } from "@mixto/connectors";
import {
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
} from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { querySlot } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createConnection } from "./connections";
import { estimateQuery, fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

let t: TestDatabase;
let lines: string[];
let deps: QueryRunDeps;
let workspaceId: string;
let owner: Actor;
let connectionId: string;

beforeAll(async () => {
  t = await createTestDatabase();
  await t.db.execute(sql`
    create function refuse_slot_release() returns trigger language plpgsql as
    $$ begin raise exception 'no se puede soltar'; end $$`);
  await t.db.execute(sql`
    create trigger refuse_slot_release before delete on query_slot
    for each row when (old.state = 'running') execute function refuse_slot_release()`);
});
afterAll(async () => {
  await t?.drop();
});

beforeEach(async () => {
  lines = [];
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([createSampleSource()]));
  deps = {
    db: t.db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "debug", sink: (line) => lines.push(line) }),
    limits: {
      maxRows: 1000,
      timeoutMs: 10_000,
      maxResultBytes: 1024 * 1024,
      maxBytesRead: 10 ** 9,
    },
    concurrency: { maxConcurrent: 8, maxWaiting: 16, maxWaitMs: 5000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
  };
  workspaceId = await insertWorkspace(t.db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const ana = await insertUser(t.db, `ana-${uuidv7()}@ejemplo.test`, "Ana");
  owner = await addMember(t.db, workspaceId, ana.id, OWNER_ROLE);
  connectionId = (
    await createConnection(roomy(deps), owner, {
      workspaceId,
      name: "Tienda",
      connectorId: "memory-sql",
      config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
    })
  ).id;
});

const request = () => ({
  target: {
    kind: "ad_hoc" as const,
    connectionId,
    text: 'select * from "tienda"."clientes"',
    parameters: [],
  },
  params: {},
});

/** El lugar que quedó tomado y la única línea del registro que lo dice. */
async function stuckSlot() {
  const slots = await t.db.select().from(querySlot).where(eq(querySlot.connectionId, connectionId));
  expect(slots).toHaveLength(1);
  const told = lines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.msg === "query.slot.release_failed");
  expect(told).toHaveLength(1);
  expect(told[0]).toMatchObject({
    level: "warn",
    workspaceId,
    connectionId,
    slotId: slots[0]?.id,
    // La causa va, sin el mensaje del RAISE: puede repetir lo que recibió.
    error: { cause: { code: "P0001" } },
  });
  expect(JSON.stringify(told[0])).not.toContain("tienda");
}

describe("un lugar que no se puede soltar queda dicho en el registro", () => {
  it("al ejecutar, quien pregunta recibe sus filas", async () => {
    const result = await runQuery(deps, owner, workspaceId, { ...request(), origin: "editor" });
    expect(result.rows.length).toBeGreaterThan(0);
    await stuckSlot();
  });

  it("al estimar, quien pregunta recibe su estimación", async () => {
    const told = await estimateQuery(deps, owner, workspaceId, request());
    expect(told.kind).toBe("estimated");
    await stuckSlot();
  });
});
