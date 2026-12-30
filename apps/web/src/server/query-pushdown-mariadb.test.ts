/**
 * A connection type that does not know how to summarize at the source (does not declare `grouping`). On a
 * result that does not fit in the row cap it does not give a number calculated with a part: it says it
 * cannot, and the widget reads it with its text. It is a real MariaDB with that declaration taken away.
 * The data is made up.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMariadbConnector } from "@mixto/connector-mysql";
import {
  createTestDatabase as createMysqlDatabase,
  type TestDatabase as MysqlDatabase,
} from "@mixto/connector-mysql/testing";
import { createConnectorRegistry, defineConnector } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { serviceSuite } from "@mixto/connectors/testing/services";
import {
  type Actor,
  createLogger,
  createSecretBox,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { type Database, workspace } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { createDiskFileStore, createPostgresCache, createResultCache } from "@mixto/platform";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { applyPart } from "../lib/viewer/data-state";
import { createConnection } from "./connections";
import { createDataset, saveVersion } from "./datasets";
import { errorPart } from "./page-data";
import { fingerprintKey, type QueryRunDeps } from "./query-run";
import { runShapedQuery } from "./query-shape";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);

const CEILING = {
  maxRows: 100_000,
  timeoutMs: 30_000,
  maxResultBytes: 64 * 1024 * 1024,
  maxBytesRead: 10 ** 10,
};

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

function withoutGrouping() {
  const { manifest, test, open } = createMariadbConnector();
  // Without summarizing, formulas are not calculated either: they are removed together.
  const { grouping: _, formulas: _f, valueTypes: _v, ...dialect } = manifest.dialect;
  return defineConnector({ manifest: { ...manifest, dialect }, upgrades: {}, test, open });
}

serviceSuite("mariadb", ["TEST_MARIADB_URL"], "tablas grandes sobre mariadb", () => {
  let app: TestDatabase;
  let db: Database;
  let source: MysqlDatabase;
  let dir: string;
  let workspaceId: string;
  let ana: Actor;
  let datasetId: string;

  const runner = new ShapeRunner({
    ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
    workerOptions: COMPILED,
  });

  function makeDeps(): QueryRunDeps {
    const registry = createConnectorRegistry();
    registry.register(withoutGrouping());
    const cache = createPostgresCache(db);
    return {
      db,
      box,
      registry,
      network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
      logger: createLogger({ level: "error", sink: () => undefined }),
      limits: CEILING,
      concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 5000 },
      fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
      queryCache: {
        results: createResultCache({
          cache,
          files: createDiskFileStore(dir),
          inlineMaxBytes: 256 * 1024,
          maxAgeMs: 24 * 3600_000,
          now: () => new Date(),
          pollMs: { min: 10, max: 50 },
        }),
        cache,
        installation: { kind: "none" },
        maxAgeMs: 24 * 3600_000,
        now: () => new Date(),
      },
    };
  }

  beforeAll(async () => {
    app = await createTestDatabase();
    db = app.db;
    dir = await mkdtemp(join(tmpdir(), "mixto-fuente-mariadb-"));
    source = await createMysqlDatabase("TEST_MARIADB_URL");
    const { admin } = source;
    await admin.query("CREATE TABLE v (id int primary key, t varchar(20))");
    const rows = Array.from({ length: 200 }, (_, k) => `(${k + 1}, 'grupo ${k % 3}')`);
    await admin.query(`INSERT INTO v VALUES ${rows.join(",")}`);
    workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    await db
      .update(workspace)
      .set({ timezone: "America/Santiago" })
      .where(eq(workspace.id, workspaceId));
    const user = await insertUser(db, `ana-${uuidv7()}@ejemplo.test`);
    ana = await addMember(db, workspaceId, user.id, OWNER_ROLE);
    const connection = await createConnection(roomy(makeDeps()), ana, {
      workspaceId,
      name: "Fuente",
      connectorId: "mariadb",
      config: source.reader,
    });
    const created = await createDataset({ db }, ana, {
      workspaceId,
      connectionId: connection.id,
      name: "V",
      query: "select * from v order by id",
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
    datasetId = created.id;
  }, 60_000);

  afterAll(async () => {
    await runner.close();
    await source?.drop();
    await app?.drop();
    await rm(dir, { recursive: true, force: true });
  });

  it("agrupar lo que no cabe llega al widget como que este tipo de conexión no resume", async () => {
    const response = await runShapedQuery(makeDeps(), ana, workspaceId, {
      datasetId,
      params: {},
      results: new Map([
        [
          "r",
          {
            shape: { groupBy: ["t"], measures: [{ name: "n", agg: "count_rows" as const }] },
            slots: { x: ["t"], y: ["n"] },
          },
        ],
      ]),
      variables: {},
      runner,
      limits: { maxRows: 40 },
    });
    expect(response.run.truncated).toBe(true);
    const outcome = response.results.get("r");
    if (outcome === undefined || outcome.ok) throw new Error("should have failed");
    const part = errorPart("w", outcome.error);
    expect(applyPart({}, new Set(["w"]), part)).toEqual({
      w: { kind: "error", reason: "source_cannot_group", sourceClass: null },
    });
  });
});
