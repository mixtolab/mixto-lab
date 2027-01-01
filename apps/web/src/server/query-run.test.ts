/**
 * Running a query (task 9 of F1): the nine steps on the app side, with the real database and the
 * fake sources. The people, sources and values are made up.
 */
import { randomBytes } from "node:crypto";
import { createConnectorRegistry } from "@mixto/connectors";
import {
  createLeakyConnector,
  createMemoryInlineConnector,
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  leaksIn,
  type MemorySource,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
} from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  type DatasetParameter,
  isAppError,
  type Logger,
  loadConfig,
  OWNER_ROLE,
  secretKeyringFrom,
  toPublicError,
  uuidv7,
} from "@mixto/core";
import {
  closeDatabase,
  createDatabase,
  type Database,
  group,
  groupMember,
  queryRun,
  querySlot,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed, vi } from "vitest";
import { createConnection, getConnection, updateConnection } from "./connections";
import { createDataset, deleteDataset, saveVersion } from "./datasets";
import { fingerprintKey, type QueryRunDeps, type QueryRunRequest, runQuery } from "./query-run";
import { installLimits } from "./query-run-deps";
import { slotCounters } from "./query-slots";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

/** The test ceiling: small, to see each limit without moving much data. */
const CEILING = {
  maxRows: 1000,
  timeoutMs: 10_000,
  maxResultBytes: 1024 * 1024,
  maxBytesRead: 10 ** 9,
};
/** The test concurrency: roomy, except where a test lowers it. */
const CONCURRENCY = { maxConcurrent: 8, maxWaiting: 16, maxWaitMs: 5000 };
const SLOW_PORT = 7001;

let t: TestDatabase;
let db: Database;
let lines: string[];
let logger: Logger;
let deps: QueryRunDeps;
let sample: MemorySource;
let slow: MemorySource;
let workspaceId: string;
let owner: Actor;
let editor: Actor;
let viewer: Actor;
let sqlConnection: string;
let slowConnection: string;
let inlineConnection: string;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

beforeEach(async () => {
  lines = [];
  logger = createLogger({ level: "debug", sink: (line) => lines.push(line) });
  sample = createSampleSource();
  slow = createSampleSource({ port: SLOW_PORT, batchDelayMs: 400 });
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([sample, slow]));
  registry.register(createMemoryInlineConnector([sample]));
  registry.register(createLeakyConnector());
  const network = createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network;
  deps = {
    db,
    box,
    registry,
    network,
    logger,
    limits: CEILING,
    concurrency: CONCURRENCY,
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const ana = await insertUser(db, `ana-${uuidv7()}@ejemplo.test`, "Ana");
  const beto = await insertUser(db, `beto-${uuidv7()}@ejemplo.test`, "Beto");
  const caro = await insertUser(db, `caro-${uuidv7()}@ejemplo.test`, "Caro");
  owner = await addMember(db, workspaceId, ana.id, OWNER_ROLE);
  editor = await addMember(db, workspaceId, beto.id, "editor");
  viewer = await addMember(db, workspaceId, caro.id, "viewer");
  const connect = async (connectorId: string, name: string, port = 7000) =>
    (
      await createConnection(roomy(deps), owner, {
        workspaceId,
        name,
        connectorId,
        config: { host: SAMPLE_HOST, port, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
  sqlConnection = await connect("memory-sql", "Tienda");
  slowConnection = await connect("memory-sql", "Tienda lenta", SLOW_PORT);
  inlineConnection = await connect("memory-inline", "Tienda en línea");
});

const CUSTOMERS = 'select * from "tienda"."clientes"';
const BY_REGION = `${CUSTOMERS} where "region" = {{region}}`;
const REGION: DatasetParameter = {
  name: "region",
  label: null,
  required: true,
  type: "text",
  default: null,
  validation: { minLength: null, maxLength: null },
};

function adHoc(
  text: string,
  extra: Partial<Omit<QueryRunRequest, "target">> & {
    connectionId?: string;
    parameters?: DatasetParameter[];
  } = {},
): QueryRunRequest {
  const { connectionId, parameters, ...rest } = extra;
  return {
    target: {
      kind: "ad_hoc",
      connectionId: connectionId ?? sqlConnection,
      text,
      parameters: parameters ?? [],
    },
    params: {},
    origin: "editor",
    ...rest,
  };
}

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return error;
  }
  throw new Error("expected an error");
}

const runs = () => db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId));

describe("una consulta suelta de punta a punta", () => {
  it("corre, responde por filas y deja su rastro sin valores", async () => {
    const result = await runQuery(
      deps,
      editor,
      workspaceId,
      adHoc(BY_REGION, { parameters: [REGION], params: { region: "norte" } }),
    );
    expect(result).toMatchObject({
      columns: [
        { name: "nombre", type: "text" },
        { name: "region", type: "text" },
        { name: "compras", type: "integer" },
      ],
      rows: [
        ["Ana Rojas", "norte", 12],
        ["Marta Gil", "norte", 7],
      ],
      truncated: false,
      truncatedBy: null,
      origin: "source",
      ageSeconds: null,
    });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    const [run] = await runs();
    expect(run).toMatchObject({
      id: result.runId,
      userId: editor.userId,
      origin: "editor",
      connectionId: sqlConnection,
      datasetId: null,
      status: "succeeded",
      fromCache: false,
      rowCount: 2,
      truncatedBy: null,
      errorCode: null,
    });
    expect(run?.paramsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(run?.bytesRead).toBeGreaterThan(0);
    expect(run?.resultBytes).toBeGreaterThan(0);
    // Neither the value nor the rows are left in the history or in the log.
    expect(JSON.stringify(run)).not.toContain("norte");
    expect(lines.some((line) => line.includes('"query.run"'))).toBe(true);
    expect(lines.join("\n")).not.toContain("norte");
    expect(lines.join("\n")).not.toContain("Ana Rojas");
  });

  it("los mismos valores dejan la misma huella; otros valores u otro contexto, otra", async () => {
    const byRegion = (region: string) =>
      adHoc(BY_REGION, { parameters: [REGION], params: { region } });
    await runQuery(deps, editor, workspaceId, byRegion("norte"));
    await runQuery(deps, editor, workspaceId, byRegion("norte"));
    await runQuery(deps, editor, workspaceId, byRegion("sur"));
    const withEmail = adHoc(`${BY_REGION} [[ and {{user.email}} = {{region}} ]]`, {
      parameters: [REGION],
      params: { region: "norte" },
    });
    // With a context variable, the fingerprint changes with whoever asks.
    await failure(runQuery(deps, editor, workspaceId, withEmail));
    await failure(runQuery(deps, owner, workspaceId, withEmail));
    const hashes = (await runs()).map((run) => run.paramsHash);
    expect(hashes[0]).toBe(hashes[1]);
    expect(hashes[2]).not.toBe(hashes[0]);
    expect(hashes[3]).not.toBe(hashes[0]);
    expect(hashes[3]).not.toBe(hashes[4]);
  });

  it("el contexto lo pone el servidor: los grupos de quien pide y la zona del espacio", async () => {
    // The fake source does not understand this query, but the fingerprint is calculated first.
    const usesContext = adHoc(
      `${CUSTOMERS} where "region" in ({{user.groups}}) and {{workspace.timezone}} = 'x'`,
    );
    const hashNow = async () => {
      await failure(runQuery(deps, editor, workspaceId, usesContext));
      return (await runs()).at(-1)?.paramsHash;
    };
    const alone = await hashNow();
    expect(await hashNow()).toBe(alone);
    const [team] = await db.insert(group).values({ workspaceId, name: "ventas" }).returning();
    if (!team) throw new Error("group");
    await db.insert(groupMember).values({ workspaceId, groupId: team.id, userId: editor.userId });
    const inGroup = await hashNow();
    expect(inGroup).not.toBe(alone);
    await db.update(workspace).set({ timezone: "Etc/GMT+5" }).where(eq(workspace.id, workspaceId));
    expect(await hashNow()).not.toBe(inGroup);

    // What the request sends as context does not get in: it is not declared.
    const error = await failure(
      runQuery(
        deps,
        editor,
        workspaceId,
        adHoc(CUSTOMERS, { params: { user: { email: "otra@ejemplo.test" } } }),
      ),
    );
    expect(error.details.reason).toBe("invalid_parameters");
  });

  it("en una fuente sin parámetros, con su función de escape", async () => {
    const result = await runQuery(
      deps,
      editor,
      workspaceId,
      adHoc("select * from `tienda`.`clientes` where `nombre` = {{region}}", {
        connectionId: inlineConnection,
        parameters: [REGION],
        params: { region: "O'Brien; --" },
      }),
    );
    expect(result.rows).toEqual([["O'Brien; --", "sur", 1]]);
  });
});

describe("límites", () => {
  it("quien pide los baja; nunca los sube por encima de la instalación", async () => {
    const lowered = await runQuery(
      deps,
      editor,
      workspaceId,
      adHoc(CUSTOMERS, { limits: { maxRows: 2 } }),
    );
    expect(lowered.rows).toHaveLength(2);
    expect(lowered).toMatchObject({ truncated: true, truncatedBy: "rows" });

    const ceiling = { ...deps, limits: { ...CEILING, maxRows: 3 } };
    const raised = await runQuery(
      ceiling,
      editor,
      workspaceId,
      adHoc(CUSTOMERS, { limits: { maxRows: 1_000_000 } }),
    );
    expect(raised.rows).toHaveLength(3);
    expect((await runs()).map((run) => run.truncatedBy)).toEqual(["rows", "rows"]);
  });

  it("el tamaño del resultado corta y se informa", async () => {
    const result = await runQuery(
      deps,
      editor,
      workspaceId,
      adHoc(CUSTOMERS, { limits: { maxResultBytes: 160 } }),
    );
    expect(result.truncatedBy).toBe("result_size");
    expect(result.rows.length).toBeLessThan(5);
  });

  it("el tiempo corta, con la clase y el límite, y queda en el historial", async () => {
    const error = await failure(
      runQuery(
        { ...deps, limits: { ...CEILING, timeoutMs: 100 } },
        editor,
        workspaceId,
        adHoc('select * from "tienda"."pedidos"', { connectionId: slowConnection }),
      ),
    );
    expect(toPublicError(error)).toMatchObject({
      code: "source_error",
      details: { errorClass: "timeout", limit: "time", max: 100 },
    });
    expect(slow.activity.cancelled).toBe(1);
    const [run] = await runs();
    expect(run).toMatchObject({
      status: "failed",
      errorCode: "source_error",
      errorClass: "timeout",
      error: { errorClass: "timeout" },
    });
    expect(error.details.runId).toBe(run?.id);
  });

  it("abrir la sesión cuenta en el tiempo, y la que abre tarde se cierra", async () => {
    const memory = createMemorySqlConnector([sample]);
    type MemoryConfig = Parameters<typeof memory.open>[0];
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let opened = 0;
    deps.registry.register({
      ...memory,
      manifest: { ...memory.manifest, id: "memory-late" },
      async open(config: MemoryConfig, context: Parameters<typeof memory.open>[1]) {
        await gate;
        const session = await memory.open(config, context);
        opened += 1;
        return session;
      },
    });
    const late = await createConnection(roomy(deps), owner, {
      workspaceId,
      name: "Tienda que tarda en abrir",
      connectorId: "memory-late",
      config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
    });
    const error = await failure(
      runQuery(
        { ...deps, limits: { ...CEILING, timeoutMs: 100 } },
        editor,
        workspaceId,
        adHoc(CUSTOMERS, { connectionId: late.id }),
      ),
    );
    // It responded with the session still not open.
    expect(opened).toBe(0);
    expect(error.details).toMatchObject({ errorClass: "timeout", limit: "time", max: 100 });
    const [run] = await runs();
    expect(run).toMatchObject({ status: "failed", errorClass: "timeout", connectionId: late.id });

    release();
    await vi.waitFor(() => expect(opened).toBe(1));
    await vi.waitFor(() => expect(sample.activity.openSessions).toBe(0));
    expect(sample.activity.queries).toBe(0);
  });

  it("los bytes leídos se estiman antes y no se ejecuta lo que se pasa", async () => {
    const error = await failure(
      runQuery(deps, editor, workspaceId, adHoc(CUSTOMERS, { limits: { maxBytesRead: 10 } })),
    );
    expect(error.details).toMatchObject({ errorClass: "limit_exceeded", limit: "bytes_read" });
    expect(sample.activity.queries).toBe(0);
  });

  it("un límite pedido que no es un entero desde 1 se rechaza", async () => {
    const error = await failure(
      runQuery(deps, editor, workspaceId, adHoc(CUSTOMERS, { limits: { maxRows: 0 } })),
    );
    expect(error.details).toMatchObject({ reason: "invalid_limits", limit: "maxRows" });
  });

  it("la configuración da el techo en sus unidades", () => {
    const config = loadConfig({
      DATABASE_URL: "postgres://usuario:clave@localhost:5432/mixto",
      APP_URL: "http://localhost:3000",
      AUTH_SECRET: "a".repeat(32),
      TICK_SECRET: "b".repeat(32),
      MASTER_KEY: `k1:${randomBytes(32).toString("base64")}`,
      FILES_DIR: "/tmp/mixto",
      QUERY_TIMEOUT_SECONDS: "30",
      QUERY_MAX_RESULT_MB: "2",
      QUERY_MAX_READ_GB: "3",
    });
    expect(installLimits(config)).toEqual({
      maxRows: 100_000,
      timeoutMs: 30_000,
      maxResultBytes: 2 * 1024 * 1024,
      maxBytesRead: 3 * 1024 ** 3,
    });
  });
});

describe("whoever uses the data and does not change it (ADR 0393)", () => {
  /** A table with what is published and a draft that says something else. */
  const table = async () => {
    const made = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: sqlConnection,
      name: `Clientes ${uuidv7()}`,
      query: CUSTOMERS,
    });
    const target = { workspaceId, datasetId: made.id };
    await saveVersion({ db }, owner, { ...target, publish: true });
    return target;
  };
  const of = (
    datasetId: string,
    source: "published" | "draft",
    rest: Partial<Omit<QueryRunRequest, "target">> = {},
  ): QueryRunRequest => ({
    target: { kind: "dataset", datasetId, source },
    params: {},
    origin: "editor",
    ...rest,
  });
  let user: Actor;
  beforeEach(async () => {
    const { id } = await insertUser(db, `dora-${uuidv7()}@ejemplo.test`, "Dora");
    user = await addMember(db, workspaceId, id, "page_editor");
  });

  it("sees the rows of a published table", async () => {
    const { datasetId } = await table();
    const result = await runQuery(deps, user, workspaceId, of(datasetId, "published"));
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.rows).toEqual(
      (await runQuery(deps, editor, workspaceId, of(datasetId, "published"))).rows,
    );
  });

  it("does not see one that was never published, nor runs a draft or a query of their own", async () => {
    const { datasetId } = await table();
    const unpublished = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: sqlConnection,
      name: `Borrador ${uuidv7()}`,
      query: CUSTOMERS,
    });
    const refused = [
      adHoc(CUSTOMERS),
      of(datasetId, "draft"),
      of(unpublished.id, "draft"),
      of(unpublished.id, "published"),
    ];
    const codes = [];
    for (const request of refused) {
      codes.push((await failure(runQuery(deps, user, workspaceId, request))).code);
    }
    expect(codes).toEqual(["forbidden", "forbidden", "forbidden", "not_found"]);
    expect(sample.activity.openSessions).toBe(0);
  });
});

describe("lo que se rechaza", () => {
  it("quien no edita consultas no corre nada, y no queda rastro", async () => {
    const error = await failure(runQuery(deps, viewer, workspaceId, adHoc(CUSTOMERS)));
    expect(error.code).toBe("forbidden");
    expect(await runs()).toEqual([]);
    expect(sample.activity.openSessions).toBe(0);
  });

  it("lo que no es una sola lectura no llega a la fuente", async () => {
    for (const text of [
      'delete from "tienda"."clientes"',
      `${CUSTOMERS}; drop table x`,
      `${CUSTOMERS} for update`,
    ]) {
      const error = await failure(runQuery(deps, editor, workspaceId, adHoc(text)));
      expect(error.details.reason).toBe("not_read_only");
    }
    expect(sample.activity.openSessions).toBe(0);
    const recorded = await runs();
    expect(recorded.map((run) => [run.status, run.errorCode, run.error])).toEqual(
      Array(3).fill(["failed", "validation_failed", { reason: "not_read_only" }]),
    );
  });

  it("un parámetro inválido nombra el campo, nunca el valor", async () => {
    const error = await failure(
      runQuery(
        deps,
        editor,
        workspaceId,
        adHoc(BY_REGION, { parameters: [REGION], params: { region: 12345 } }),
      ),
    );
    expect(error.details).toMatchObject({
      reason: "invalid_parameters",
      problems: [{ parameter: "region", problem: "wrong_type" }],
    });
    expect(JSON.stringify(toPublicError(error))).not.toContain("12345");
  });

  it("declaraciones repetidas o reservadas no corren", async () => {
    const error = await failure(
      runQuery(
        deps,
        editor,
        workspaceId,
        adHoc(BY_REGION, { parameters: [REGION, REGION, { ...REGION, name: "user" }] }),
      ),
    );
    expect(error.details.reason).toBe("invalid_declarations");
  });

  it("una conexión de otro espacio no existe", async () => {
    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    await addMember(db, other, editor.userId, "editor");
    const error = await failure(runQuery(deps, editor, other, adHoc(CUSTOMERS)));
    expect(error.code).toBe("not_found");
    for (const id of ["no-es-un-id", uuidv7()]) {
      const missing = await failure(
        runQuery(deps, editor, workspaceId, adHoc(CUSTOMERS, { connectionId: id })),
      );
      expect(missing.code).toBe("not_found");
    }
    const recorded = await runs();
    expect(recorded.map((run) => run.connectionId)).toEqual([null, null]);
  });

  describe("un parámetro que viaja con su tipo y no calza con la consulta", () => {
    const number = (name: string, integer: boolean): DatasetParameter => ({
      name,
      label: null,
      required: true,
      type: "number",
      default: null,
      validation: { min: null, max: null, integer },
    });

    it("el error dice con qué tipo viajó cada parámetro, sin su valor", async () => {
      // A number compared with a text column: with the type on the placeholder, the source no
      // longer takes it for text.
      const error = await failure(
        runQuery(
          deps,
          editor,
          workspaceId,
          adHoc(`${CUSTOMERS} where "region" = {{codigo}}`, {
            parameters: [number("codigo", false)],
            params: { codigo: 987654 },
          }),
        ),
      );
      const shown = toPublicError(error);
      expect(shown).toMatchObject({
        code: "source_error",
        details: {
          errorClass: "syntax",
          sourceError: { sourceMessage: "operator does not exist: text = decimal" },
          typedParameters: [{ parameter: "codigo", type: "decimal" }],
        },
      });
      expect(JSON.stringify(shown)).not.toContain("987654");
    });

    it("nombra cada parámetro con tipo que la consulta usa, y no los de texto", async () => {
      const error = await failure(
        runQuery(
          deps,
          editor,
          workspaceId,
          adHoc(`${CUSTOMERS} where "region" = {{codigo}}`, {
            parameters: [number("codigo", true), REGION, number("sin_usar", false)],
            params: { codigo: 7, region: "norte", sin_usar: 3 },
          }),
        ),
      );
      // Neither the text one nor the one the query does not use.
      expect(toPublicError(error)).toMatchObject({
        details: { typedParameters: [{ parameter: "codigo", type: "integer" }] },
      });
    });

    it("una consulta mal escrita sin parámetros con tipo no lleva el aviso", async () => {
      const plain = await failure(
        runQuery(deps, editor, workspaceId, adHoc('select * from "tienda"."no_existe"')),
      );
      expect(toPublicError(plain).details).not.toHaveProperty("typedParameters");
      const text = await failure(
        runQuery(
          deps,
          editor,
          workspaceId,
          adHoc(`${CUSTOMERS} where "compras" = {{region}}`, {
            parameters: [REGION],
            params: { region: "muchas" },
          }),
        ),
      );
      expect(toPublicError(text).details).toMatchObject({ errorClass: "syntax" });
      expect(toPublicError(text).details).not.toHaveProperty("typedParameters");
    });

    it("una consulta que corre bien con sus parámetros con tipo no avisa nada", async () => {
      const result = await runQuery(
        deps,
        editor,
        workspaceId,
        adHoc(`${CUSTOMERS} where "compras" = {{compras}}`, {
          parameters: [number("compras", true)],
          params: { compras: 12 },
        }),
      );
      expect(result.rows).toHaveLength(1);
    });

    it("dos parámetros sin columna al lado se comparan como números", async () => {
      // What before asked for writing `{{a}}::int`: 9 is less than 10, not the other way.
      const compare = (a: number, b: number) =>
        runQuery(
          deps,
          editor,
          workspaceId,
          adHoc(`${CUSTOMERS} where {{a}} < {{b}}`, {
            parameters: [number("a", true), number("b", true)],
            params: { a, b },
          }),
        );
      expect((await compare(9, 10)).rows).toHaveLength(5);
      expect((await compare(10, 9)).rows).toHaveLength(0);
    });
  });

  it("un error de la fuente lleva su mensaje original a quien edita, y va completo al historial", async () => {
    const error = await failure(
      runQuery(deps, editor, workspaceId, adHoc('select * from "tienda"."no_existe"')),
    );
    const shown = toPublicError(error);
    expect(shown).toMatchObject({
      code: "source_error",
      details: {
        errorClass: "syntax",
        sourceError: {
          errorClass: "syntax",
          sourceMessage: "relation tienda.no_existe does not exist",
        },
      },
    });
    const [run] = await runs();
    expect(run).toMatchObject({
      status: "failed",
      errorClass: "syntax",
      error: { errorClass: "syntax", sourceMessage: "relation tienda.no_existe does not exist" },
    });
    const logged = lines.find((line) => line.includes("query.run.failed")) ?? "";
    expect(logged).toContain("relation tienda.no_existe does not exist");
  });

  it("cancelar queda como cancelada", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const error = await failure(
      runQuery(
        deps,
        editor,
        workspaceId,
        adHoc('select * from "tienda"."pedidos"', {
          connectionId: slowConnection,
          signal: controller.signal,
        }),
      ),
    );
    expect(error.details.reason).toBe("cancelled");
    const [run] = await runs();
    expect(run).toMatchObject({ status: "cancelled", errorCode: null });
  });
});

describe("límites y concurrencia por conexión (tarea 11)", () => {
  const limitsOf = (connectionId: string, queryLimits: Record<string, number | null>) =>
    updateConnection(roomy(deps), owner, { workspaceId, connectionId, queryLimits });

  it("la conexión baja los límites de la instalación y la petición los baja más, nunca los sube", async () => {
    await limitsOf(sqlConnection, { maxRows: 3 });
    const base = await runQuery(deps, editor, workspaceId, adHoc(CUSTOMERS));
    expect(base).toMatchObject({ truncated: true, truncatedBy: "rows" });
    expect(base.rows).toHaveLength(3);
    // Asking for more than the connection does not raise them; asking for less does lower them.
    const more = await runQuery(
      deps,
      editor,
      workspaceId,
      adHoc(CUSTOMERS, { limits: { maxRows: 50 } }),
    );
    expect(more.rows).toHaveLength(3);
    const fewer = await runQuery(
      deps,
      editor,
      workspaceId,
      adHoc(CUSTOMERS, { limits: { maxRows: 1 } }),
    );
    expect(fewer.rows).toHaveLength(1);
    // A connection with more than the installation ceiling is left at the ceiling.
    await limitsOf(sqlConnection, { maxRows: 1_000_000 });
    const ceiling = await runQuery(
      { ...deps, limits: { ...CEILING, maxRows: 2 } },
      editor,
      workspaceId,
      adHoc(CUSTOMERS),
    );
    expect(ceiling.rows).toHaveLength(2);
    // Emptying it returns the ceiling.
    await limitsOf(sqlConnection, { maxRows: null });
    expect((await runQuery(deps, editor, workspaceId, adHoc(CUSTOMERS))).truncated).toBe(false);
    const detail = await getConnection(deps, owner, { workspaceId, connectionId: sqlConnection });
    expect(detail.queryLimits).toEqual({
      maxRows: null,
      timeoutSeconds: null,
      maxResultMb: null,
      maxReadGb: null,
      maxConcurrent: null,
      confirmReadMb: null,
    });
  });

  it("el tiempo de la conexión corta lo que espera respuesta, pero no lo que corre por la cola", async () => {
    await limitsOf(slowConnection, { timeoutSeconds: 1 });
    // This source takes longer than the second the connection leaves it.
    Object.assign(slow.options, { batchDelayMs: 1500 });
    const direct = await failure(
      runQuery(
        deps,
        editor,
        workspaceId,
        adHoc('select * from "tienda"."pedidos"', { connectionId: slowConnection }),
      ),
    );
    expect(direct.details).toMatchObject({ limit: "time", max: 1000 });
    const background = await runQuery(
      deps,
      editor,
      workspaceId,
      adHoc('select * from "tienda"."pedidos"', { connectionId: slowConnection, background: true }),
    );
    expect(background.rows.length).toBeGreaterThan(0);
  });

  it("con tope 1, la segunda consulta espera a la primera y nunca corren juntas", async () => {
    await limitsOf(slowConnection, { maxConcurrent: 1 });
    let peak = 0;
    const watch = setInterval(() => {
      peak = Math.max(peak, slow.activity.running);
    }, 10);
    // Once it was cut by deadline without knowing on what: if it happens again, let it say how far
    // each query got, which slots were left taken and what state the database was in.
    const started = performance.now();
    const before = { ...slotCounters };
    const finished: number[] = [];
    onTestFailed(async () => {
      // First what is in memory: if what is stuck is the database, this is written all the same.
      console.error(
        `Consultas terminadas, en ms: ${JSON.stringify(finished)}. A la fuente: ${slow.activity.queries}, ` +
          `corriendo ${slow.activity.running}. Candados reintentados: ` +
          `${slotCounters.contended - before.contended}, interbloqueos: ${slotCounters.deadlocked - before.deadlocked}.`,
      );
      // The database is read through a separate connection and with a deadline: the test pool may be
      // what is stuck.
      const aside = createDatabase(t.url, {
        poolMax: 1,
        connectTimeoutMs: 2000,
        queryTimeoutMs: 2000,
      });
      try {
        const slots = await aside.select().from(querySlot);
        const sessions = await aside.execute(
          sql`select pid, state, wait_event_type, wait_event, now() - query_start as desde,
                left(query, 200) as query
              from pg_stat_activity
              where datname = current_database() and pid <> pg_backend_pid()`,
        );
        console.error(
          `Lugares: ${JSON.stringify(slots)}. Sesiones: ${JSON.stringify(sessions.rows)}`,
        );
      } catch (error) {
        console.error("No se pudo leer la base:", error);
      } finally {
        await closeDatabase(aside);
      }
    });
    try {
      const run = async () => {
        const result = await runQuery(
          deps,
          editor,
          workspaceId,
          adHoc('select * from "tienda"."pedidos"', { connectionId: slowConnection }),
        );
        finished.push(Math.round(performance.now() - started));
        return result;
      };
      const results = await Promise.all([run(), run(), run()]);
      expect(results.map((result) => result.rows.length > 0)).toEqual([true, true, true]);
    } finally {
      clearInterval(watch);
    }
    expect(peak).toBe(1);
    expect(slow.activity.queries).toBe(3);
    expect(await db.select().from(querySlot)).toHaveLength(0);
  });

  it("con la cola llena responde 'demasiadas peticiones' y lo deja en el historial", async () => {
    await limitsOf(slowConnection, { maxConcurrent: 1 });
    const tight = { ...deps, concurrency: { ...CONCURRENCY, maxWaiting: 1 } };
    const run = (extra = {}) =>
      runQuery(
        tight,
        editor,
        workspaceId,
        adHoc('select * from "tienda"."pedidos"', { connectionId: slowConnection, ...extra }),
      );
    const first = run();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const second = run();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const error = await failure(run());
    expect(error.code).toBe("rate_limited");
    expect(error.details).toMatchObject({ reason: "connection_busy", cause: "queue_full" });
    await Promise.all([first, second]);
    const failed = (await runs()).filter((entry) => entry.status === "failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      errorCode: "rate_limited",
      error: { reason: "connection_busy" },
    });
    expect(slow.activity.queries).toBe(2);
  });

  it("quien cancela mientras espera su turno no llega a la fuente y queda como cancelada", async () => {
    await limitsOf(slowConnection, { maxConcurrent: 1 });
    const first = runQuery(
      deps,
      editor,
      workspaceId,
      adHoc('select * from "tienda"."pedidos"', { connectionId: slowConnection }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    const controller = new AbortController();
    const waiting = failure(
      runQuery(
        deps,
        editor,
        workspaceId,
        adHoc('select * from "tienda"."pedidos"', {
          connectionId: slowConnection,
          signal: controller.signal,
        }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    controller.abort();
    expect((await waiting).details.reason).toBe("cancelled");
    await first;
    expect(slow.activity.queries).toBe(1);
    expect((await runs()).map((entry) => entry.status).sort()).toEqual(["cancelled", "succeeded"]);
  });

  it("un lugar de una consulta que falla se suelta", async () => {
    const error = await failure(
      runQuery(deps, editor, workspaceId, adHoc('select * from "tienda"."no_existe"')),
    );
    expect(error.code).toBe("source_error");
    expect(await db.select().from(querySlot)).toHaveLength(0);
  });

  // Review: whoever left before the query took a slot cancelled it; it is not a failure.
  it("una petición cortada antes de tomar lugar queda como cancelada, no como falla interna", async () => {
    const controller = new AbortController();
    controller.abort();
    const error = await failure(
      runQuery(
        deps,
        editor,
        workspaceId,
        adHoc(CUSTOMERS, { connectionId: slowConnection, signal: controller.signal }),
      ),
    );
    expect(error.details.reason).toBe("cancelled");
    const [run] = await runs();
    expect(run).toMatchObject({ status: "cancelled", errorCode: null });
    expect(slow.activity.queries).toBe(0);
    expect(await db.select().from(querySlot)).toHaveLength(0);
  });
});

describe("un dataset", () => {
  it("corre su versión publicada o el borrador de quien pide", async () => {
    const created = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: sqlConnection,
      name: "Clientes por región",
      query: BY_REGION,
      definition: { parameters: [REGION], columns: [], references: [], summaryOf: null },
    });
    const target = { workspaceId, datasetId: created.id };
    const notYet = await failure(
      runQuery(deps, editor, workspaceId, {
        target: { kind: "dataset", datasetId: created.id, source: "published" },
        params: { region: "sur" },
        origin: "editor",
      }),
    );
    expect(notYet.details.reason).toBe("not_published");
    await saveVersion({ db }, owner, { ...target, publish: true });

    const published = await runQuery(deps, editor, workspaceId, {
      target: { kind: "dataset", datasetId: created.id, source: "published" },
      params: { region: "sur" },
      origin: "editor",
    });
    expect(published.rows.map((row) => row[0])).toEqual(["Luis Peña", "O'Brien; --"]);
    const draft = await runQuery(deps, owner, workspaceId, {
      target: { kind: "dataset", datasetId: created.id, source: "draft" },
      params: { region: "centro" },
      origin: "editor",
    });
    expect(draft.rows).toEqual([["Zoe Vidal", "centro", 0]]);

    const recorded = (await runs()).map((run) => [run.datasetId, run.datasetVersion, run.status]);
    // What could not be resolved is left without dataset: it is not yet known what ran.
    expect(recorded).toEqual([
      [null, null, "failed"],
      [created.id, 1, "succeeded"],
      [created.id, null, "succeeded"],
    ]);
  });

  it("borrar el dataset no se traba con su historial, que queda sin dataset", async () => {
    const created = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: sqlConnection,
      name: "Clientes que se borran",
      query: CUSTOMERS,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    const target = { workspaceId, datasetId: created.id };
    await saveVersion({ db }, owner, { ...target, publish: true });
    await runQuery(deps, editor, workspaceId, {
      target: { kind: "dataset", datasetId: created.id, source: "published" },
      params: {},
      origin: "editor",
    });

    await deleteDataset({ db }, owner, { ...target, confirm: true });

    const recorded = (await runs()).map((run) => [run.datasetId, run.datasetVersion, run.status]);
    // The number of the version that ran is kept: it is part of what happened.
    expect(recorded).toEqual([[null, 1, "succeeded"]]);
  });
});

describe("prueba del secreto filtrado", () => {
  const PASSWORD = `Cl@ve "rara" 'con' /barras\\ y +más&=?#`;
  const API_KEY = "llave-api-inventada-0a1b2c3d";
  const SECRETS = [PASSWORD, API_KEY];

  it("ningún secreto sale por lo que devuelve, lanza, escribe o guarda el motor", async () => {
    const connect = async (user: string) =>
      (
        await createConnection(roomy(deps), owner, {
          workspaceId,
          name: `Filtra ${user}`,
          connectorId: "leaky",
          config: { host: "fuente.ejemplo.test", user, password: PASSWORD, apiKey: API_KEY },
        })
      ).id;
    const errors: unknown[] = [];
    // On opening the session, and on reading the result: the connector repeats its secrets in both.
    for (const user of ["rechazada", "lectora"]) {
      const connectionId = await connect(user);
      errors.push(
        await failure(runQuery(deps, editor, workspaceId, adHoc("select 1", { connectionId }))),
      );
    }
    expect(errors).toHaveLength(2);
    expect(leaksIn(errors.map(toPublicError), SECRETS)).toEqual([]);
    expect(leaksIn(errors, SECRETS)).toEqual([]);
    expect(lines.length).toBeGreaterThan(2);
    expect(leaksIn(lines, SECRETS)).toEqual([]);
    expect(leaksIn(await runs(), SECRETS)).toEqual([]);
    expect((await runs()).map((run) => run.errorClass)).toEqual([
      "authentication",
      "authentication",
    ]);
  });
});
