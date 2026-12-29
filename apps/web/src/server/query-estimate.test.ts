/**
 * Estimating before running (task 30 of F1, ADR 0090), with the real database and a fake source
 * that reports what it would read (the one that "charges": bytes and rows). What matters:
 * estimating never executes the query, goes through the same permissions and the same data access
 * as running, and says when the source does not know how to estimate instead of making up a number.
 */
import { randomBytes } from "node:crypto";
import {
  type AnyConnector,
  type CallOptions,
  createConnectorRegistry,
  defineConnector,
  type Estimate,
  type EstimateRequest,
} from "@mixto/connectors";
import {
  createMemoryInlineConnector,
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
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
  OWNER_ROLE,
  secretKeyringFrom,
  toPublicError,
  uuidv7,
} from "@mixto/core";
import { type Database, queryRun, querySlot } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createConnection, updateConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, saveVersion } from "./datasets";
import {
  estimateQuery,
  fingerprintKey,
  type QueryEstimateRequest,
  type QueryRunDeps,
  runQuery,
} from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const CEILING = {
  maxRows: 1000,
  timeoutMs: 10_000,
  maxResultBytes: 1024 * 1024,
  maxBytesRead: 10 ** 9,
};

let t: TestDatabase;
let db: Database;
let lines: string[];
let logger: Logger;
let deps: QueryRunDeps;
let sample: MemorySource;
let workspaceId: string;
let owner: Actor;
let editor: Actor;
let viewer: Actor;
let billed: string;
let silent: string;
let hanging: string;
let sizedConnection: string;
let inline: string;
let otherSpace: string;
/** What the session of the `hanging` source does when asked to estimate. */
let hang: (call: CallOptions) => Promise<Estimate>;
/** What the "size" source reports: it is set in each test. */
let sized: Estimate = {};
/** How many sessions were opened against the source in this test. */
let opens = 0;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

/**
 * The same in-memory connector, with another name, counting how many sessions were opened (the
 * source's `openSessions` is how many are open now, not how many were opened) and, if asked, with
 * another way of estimating.
 */
function counting(
  base: ReturnType<typeof createMemorySqlConnector>,
  id: string,
  estimate?: (request: EstimateRequest, call: CallOptions) => Promise<Estimate>,
): AnyConnector {
  return defineConnector({
    upgrades: base.upgrades,
    test: base.test,
    manifest: { ...base.manifest, id },
    async open(config, context) {
      opens += 1;
      const session = await base.open(config, context);
      return { ...session, ...(estimate ? { estimate } : {}), close: () => session.close() };
    },
  }) as AnyConnector;
}

beforeEach(async () => {
  lines = [];
  logger = createLogger({ level: "debug", sink: (line) => lines.push(line) });
  sample = createSampleSource();
  const memory = createMemorySqlConnector([sample]);
  hang = async () => ({});
  sized = {};
  opens = 0;
  const inlineConnector = createMemoryInlineConnector([sample]);
  const registry = createConnectorRegistry();
  registry.register(counting(memory, "memory-sql"));
  registry.register(counting(memory, "memory-sql-silent", async () => ({})));
  registry.register(counting(memory, "memory-sql-sized", async () => sized));
  registry.register(counting(memory, "memory-sql-hanging", (_request, call) => hang(call)));
  registry.register(
    defineConnector({
      upgrades: inlineConnector.upgrades,
      test: inlineConnector.test,
      // This connector always defines how to write a value: the type leaves it optional.
      literal: inlineConnector.literal as NonNullable<typeof inlineConnector.literal>,
      manifest: inlineConnector.manifest,
      async open(config, context) {
        opens += 1;
        return inlineConnector.open(config, context);
      },
    }) as AnyConnector,
  );
  deps = {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger,
    limits: CEILING,
    concurrency: { maxConcurrent: 8, maxWaiting: 16, maxWaitMs: 5000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  otherSpace = await insertWorkspace(db, `ot-${uuidv7().slice(-8)}`, "XTS");
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  owner = await person("ana", OWNER_ROLE);
  editor = await person("beto", "editor");
  viewer = await person("caro", "viewer");
  const connect = async (connectorId: string, name: string) =>
    (
      await createConnection(roomy(deps), owner, {
        workspaceId,
        name,
        connectorId,
        config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
  billed = await connect("memory-sql", "Bodega que cobra");
  silent = await connect("memory-sql-silent", "Bodega que no informa");
  hanging = await connect("memory-sql-hanging", "Bodega que no contesta");
  sizedConnection = await connect("memory-sql-sized", "Bodega de tamaño");
  inline = await connect("memory-inline", "Fuente que no estima");
});

const CUSTOMERS = 'select * from "tienda"."clientes"';
const REGION: DatasetParameter = {
  name: "region",
  label: null,
  required: true,
  type: "text",
  default: null,
  validation: { minLength: null, maxLength: null },
};

function estimate(
  text: string,
  extra: Partial<Omit<QueryEstimateRequest, "target">> & {
    connectionId?: string;
    parameters?: DatasetParameter[];
  } = {},
): QueryEstimateRequest {
  const { connectionId, parameters, ...rest } = extra;
  return {
    target: {
      kind: "ad_hoc",
      connectionId: connectionId ?? billed,
      text,
      parameters: parameters ?? [],
    },
    params: {},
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

/** What was left in this workspace's history: the test database is shared. */
const history = () => db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId));

describe("una fuente que informa lo que leería", () => {
  it("responde bytes y filas sin ejecutar la consulta ni dejar historial", async () => {
    const told = await estimateQuery(deps, editor, workspaceId, estimate(CUSTOMERS));
    expect(told).toMatchObject({
      kind: "estimated",
      maxBytesRead: CEILING.maxBytesRead,
      overLimit: false,
    });
    if (told.kind !== "estimated") throw new Error("expected an estimate");
    expect(told.bytesRead).toBeGreaterThan(0);
    expect(told.rows).toBeGreaterThan(0);
    // It never got to execute: the source saw no query, and there is no history row.
    expect(sample.activity.queries).toBe(0);
    expect(opens).toBe(1);
    expect(await history()).toHaveLength(0);
    expect(await db.select().from(querySlot)).toHaveLength(0);
    // The log line says what it was, without text or rows.
    const logged = lines.find((line) => line.includes("query.estimate")) ?? "";
    expect(logged).toContain("estimated");
    expect(logged).not.toContain("clientes");
  });

  it("la estimación coincide con lo que la fuente leería al ejecutar", async () => {
    const told = await estimateQuery(deps, editor, workspaceId, estimate(CUSTOMERS));
    const ran = await runQuery(deps, editor, workspaceId, {
      target: { kind: "ad_hoc", connectionId: billed, text: CUSTOMERS, parameters: [] },
      params: {},
      origin: "editor",
    });
    expect(ran.rows.length).toBeGreaterThan(0);
    if (told.kind !== "estimated") throw new Error("expected an estimate");
    expect(told.rows).toBe(ran.rows.length);
    expect(sample.activity.queries).toBe(1);
  });

  it("dice el tope que valdría al ejecutar: el de la petición lo baja, nunca lo sube", async () => {
    const lowered = await estimateQuery(
      deps,
      editor,
      workspaceId,
      estimate(CUSTOMERS, { limits: { maxBytesRead: 10 } }),
    );
    expect(lowered).toMatchObject({ kind: "estimated", maxBytesRead: 10, overLimit: true });
    if (lowered.kind !== "estimated") throw new Error("expected an estimate");
    // The estimate passes the cap: the caller can say so, and running would not go to the source.
    expect(lowered.bytesRead).toBeGreaterThan(10);
    const raised = await estimateQuery(
      deps,
      editor,
      workspaceId,
      estimate(CUSTOMERS, { limits: { maxBytesRead: 10 ** 12 } }),
    );
    expect(raised).toMatchObject({ maxBytesRead: CEILING.maxBytesRead, overLimit: false });
    expect(sample.activity.queries).toBe(0);
  });

  it("los valores viajan a la fuente, y no quedan en el registro", async () => {
    const told = await estimateQuery(
      deps,
      editor,
      workspaceId,
      estimate(`${CUSTOMERS} where "region" = {{region}}`, {
        parameters: [REGION],
        params: { region: "norte" },
      }),
    );
    expect(told.kind).toBe("estimated");
    expect(lines.join("\n")).not.toContain("norte");
    expect(sample.activity.queries).toBe(0);
  });

  it("un dataset se estima en su borrador y en su versión publicada", async () => {
    const created = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: billed,
      name: "Clientes",
      query: CUSTOMERS,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    const target = { workspaceId, datasetId: created.id };
    const draft = { kind: "dataset" as const, datasetId: created.id, source: "draft" as const };
    expect(
      (await estimateQuery(deps, owner, workspaceId, { target: draft, params: {} })).kind,
    ).toBe("estimated");
    // The published one does not exist yet: it is the same rejection as on running.
    const notYet = await failure(
      estimateQuery(deps, owner, workspaceId, {
        target: { ...draft, source: "published" },
        params: {},
      }),
    );
    expect(notYet.details.reason).toBe("not_published");
    await saveVersion({ db }, owner, { ...target, publish: true });
    const published = await estimateQuery(deps, editor, workspaceId, {
      target: { ...draft, source: "published" },
      params: {},
    });
    expect(published.kind).toBe("estimated");
    expect(sample.activity.queries).toBe(0);
    expect(await history()).toHaveLength(0);
  });
});

describe("una fuente que no estima, o que no informó", () => {
  it("una fuente que no declara estimar lo dice, sin abrir su sesión ni dar un número", async () => {
    const told = await estimateQuery(
      deps,
      editor,
      workspaceId,
      estimate(CUSTOMERS, { connectionId: inline }),
    );
    expect(told).toEqual({ kind: "unsupported" });
    expect(opens).toBe(0);
    expect(sample.activity.queries).toBe(0);
  });

  it("una fuente que sabe estimar y no informó nada responde 'unknown', con su tope", async () => {
    const told = await estimateQuery(
      deps,
      editor,
      workspaceId,
      estimate(CUSTOMERS, { connectionId: silent }),
    );
    expect(told).toEqual({
      kind: "unknown",
      maxBytesRead: CEILING.maxBytesRead,
      confirmReadBytes: null,
    });
    expect(sample.activity.queries).toBe(0);
  });
});

describe("los mismos permisos y el mismo acceso que ejecutar", () => {
  it("quien no edita consultas no estima, y la fuente no ve nada", async () => {
    const error = await failure(estimateQuery(deps, viewer, workspaceId, estimate(CUSTOMERS)));
    expect(error.code).toBe("forbidden");
    expect(opens).toBe(0);
  });

  it("una conexión de otro espacio no existe", async () => {
    const foreign = (
      await createConnection(roomy(deps), await asOwnerOf(otherSpace), {
        workspaceId: otherSpace,
        name: "De otro espacio",
        connectorId: "memory-sql",
        config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
    const error = await failure(
      estimateQuery(deps, editor, workspaceId, estimate(CUSTOMERS, { connectionId: foreign })),
    );
    expect(error.code).toBe("not_found");
    expect(opens).toBe(0);
  });

  it("lo que no es una sola lectura, o un valor inválido, se rechaza antes de ir a la fuente", async () => {
    const write = await failure(
      estimateQuery(deps, editor, workspaceId, estimate('delete from "tienda"."clientes"')),
    );
    expect(write.details.reason).toBe("not_read_only");
    const bad = await failure(
      estimateQuery(
        deps,
        editor,
        workspaceId,
        estimate(`${CUSTOMERS} where "region" = {{region}}`, {
          parameters: [REGION],
          params: {},
        }),
      ),
    );
    expect(bad.details.reason).toBe("invalid_parameters");
    expect(opens).toBe(0);
    expect(sample.activity.queries).toBe(0);
  });

  describe("con una política de acceso de por medio", () => {
    let governedDataset: string;
    beforeEach(async () => {
      const created = await createDataset({ db }, owner, {
        workspaceId,
        connectionId: billed,
        name: "Clientes protegidos",
        query: CUSTOMERS,
        definition: { parameters: [], columns: [], references: [], summaryOf: null },
      });
      governedDataset = created.id;
      await saveVersion({ db }, owner, { workspaceId, datasetId: created.id, publish: true });
      await setDatasetAccess({ db }, owner, {
        workspaceId,
        datasetId: created.id,
        rows: [],
        columns: [{ column: "compras", class: "sensitive" }],
      });
    });

    it("la versión publicada se estima sin el conteo de filas, que es el de antes del filtro", async () => {
      const told = await estimateQuery(deps, editor, workspaceId, {
        target: { kind: "dataset", datasetId: governedDataset, source: "published" },
        params: {},
      });
      expect(told.kind).toBe("estimated");
      if (told.kind !== "estimated") throw new Error("expected an estimate");
      expect(told.rows).toBeNull();
      expect(told.bytesRead).toBeGreaterThan(0);
    });

    it("el SQL libre sobre esa conexión se rechaza a quien no la ve entera, sin sondear la fuente", async () => {
      const error = await failure(estimateQuery(deps, editor, workspaceId, estimate(CUSTOMERS)));
      expect(error.code).toBe("forbidden");
      expect(error.details.reason).toBe("data_access_restricted");
      expect(opens).toBe(0);
      // An estimate is not a run: not even the attempt stays in the history.
      expect(await history()).toHaveLength(0);
      // Whoever sees it whole can indeed estimate free SQL (and does not get the rows).
      const whole = await estimateQuery(deps, owner, workspaceId, estimate(CUSTOMERS));
      expect(whole.kind).toBe("estimated");
    });
  });
});

describe("cuando la fuente falla", () => {
  it("un error de la fuente sale por su clase, con su mensaje solo a quien edita, y sin número de ejecución", async () => {
    const error = await failure(
      estimateQuery(deps, editor, workspaceId, estimate('select * from "tienda"."no_existe"')),
    );
    const shown = toPublicError(error);
    expect(shown).toMatchObject({
      code: "source_error",
      details: {
        errorClass: "syntax",
        sourceError: { sourceMessage: "relation tienda.no_existe does not exist" },
      },
    });
    // It is not a run: there is no run number to point to nor history.
    expect(shown.details).not.toHaveProperty("runId");
    expect(await history()).toHaveLength(0);
    expect(await db.select().from(querySlot)).toHaveLength(0);
    expect(lines.some((line) => line.includes("query.estimate.failed"))).toBe(true);
  });

  /**
   * Makes the source never answer. `reached` waits until the source has been asked, however long it
   * takes to get there; if the estimate ends before that, it fails with what it ended with.
   */
  function silence() {
    const source = { aborted: false };
    let asked: () => void = () => {};
    const called = new Promise<void>((resolve) => {
      asked = resolve;
    });
    hang = (call) =>
      new Promise((_resolve, reject) => {
        call.signal.addEventListener("abort", () => {
          source.aborted = true;
          reject(call.signal.reason);
        });
        asked();
      });
    const reached = (pending: Promise<unknown>) =>
      Promise.race([
        called,
        pending.then((ended) => {
          throw new Error("The estimate ended before reaching the source", { cause: ended });
        }),
      ]);
    return { source, reached };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("una fuente que no contesta se corta en el plazo, y el lugar de la conexión se suelta", async () => {
    const { source, reached } = silence();
    // The test moves the clock: the deadline cannot pass while the database is slow, only when told.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const pending = failure(
      estimateQuery(
        deps,
        editor,
        workspaceId,
        estimate(CUSTOMERS, { connectionId: hanging, limits: { timeoutMs: 200 } }),
      ),
    );
    await reached(pending);
    vi.advanceTimersByTime(199);
    expect(source.aborted).toBe(false);
    // While it waits it has its slot on the connection: it counts for the cap of queries at once.
    expect(await db.select().from(querySlot)).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(source.aborted).toBe(true);
    const error = await pending;
    expect(error.code).toBe("source_error");
    expect(error.details).toMatchObject({ errorClass: "timeout" });
    expect(await db.select().from(querySlot)).toHaveLength(0);
  });

  it("quien deja de esperar corta la estimación en la fuente", async () => {
    const { source, reached } = silence();
    // With the clock stopped the deadline never comes: only the person who asked can cut it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const controller = new AbortController();
    const pending = failure(
      estimateQuery(
        deps,
        editor,
        workspaceId,
        estimate(CUSTOMERS, { connectionId: hanging, signal: controller.signal }),
      ),
    );
    await reached(pending);
    expect(source.aborted).toBe(false);
    expect(await db.select().from(querySlot)).toHaveLength(1);
    controller.abort();
    expect(source.aborted).toBe(true);
    const error = await pending;
    expect(error.details).toMatchObject({ reason: "cancelled" });
    expect(await db.select().from(querySlot)).toHaveLength(0);
  });
});

describe("el umbral de aviso de la conexión (ADR 0090)", () => {
  const MB = 1024 * 1024;
  const threshold = (connectionId: string, confirmReadMb: number | null) =>
    updateConnection(roomy(deps), owner, {
      workspaceId,
      connectionId,
      queryLimits: { confirmReadMb },
    });
  const told = async (connectionId = sizedConnection) => {
    const answer = await estimateQuery(
      deps,
      editor,
      workspaceId,
      estimate(CUSTOMERS, { connectionId }),
    );
    if (answer.kind !== "estimated") throw new Error("expected an estimate");
    return answer;
  };

  it("sin umbral nunca pide confirmar, por grande que sea lo estimado", async () => {
    sized = { bytesRead: 5000 * MB };
    expect(await told()).toMatchObject({ confirmReadBytes: null, overConfirm: false });
  });

  it("con umbral, pide confirmar desde ese tamaño: debajo no, en el umbral y encima sí", async () => {
    await threshold(sizedConnection, 100);
    sized = { bytesRead: 100 * MB - 1 };
    expect(await told()).toMatchObject({ confirmReadBytes: 100 * MB, overConfirm: false });
    sized = { bytesRead: 100 * MB };
    expect(await told()).toMatchObject({ overConfirm: true });
    // The threshold is not the read cap: they are two things, each with its own count. With 5000 MB
    // both are passed (the test ceiling is 10^9 bytes); with 100 MB, only the threshold.
    sized = { bytesRead: 5000 * MB };
    expect(await told()).toMatchObject({ overConfirm: true, overLimit: true });
    sized = { bytesRead: 100 * MB };
    expect(await told()).toMatchObject({ overConfirm: true, overLimit: false });
    expect(sample.activity.queries).toBe(0);
  });

  it("si la fuente no informó bytes no se puede saber si lo alcanza: se pide confirmar, y lleva el umbral", async () => {
    await threshold(sizedConnection, 100);
    sized = { rows: 10 };
    expect(await told()).toMatchObject({ bytesRead: null, overConfirm: true });
    // Without a threshold, there is nothing to confirm.
    await threshold(sizedConnection, null);
    expect(await told()).toMatchObject({ bytesRead: null, overConfirm: false });
    await threshold(sizedConnection, 100);
    sized = {};
    const unknown = await estimateQuery(
      deps,
      editor,
      workspaceId,
      estimate(CUSTOMERS, { connectionId: sizedConnection }),
    );
    expect(unknown).toEqual({
      kind: "unknown",
      maxBytesRead: CEILING.maxBytesRead,
      confirmReadBytes: 100 * MB,
    });
  });

  it("con un filtro de filas de por medio pide confirmar igual, sin entregar el número", async () => {
    await threshold(sizedConnection, 100);
    const created = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: sizedConnection,
      name: "Clientes por región",
      query: CUSTOMERS,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, owner, { workspaceId, datasetId: created.id, publish: true });
    const regionId = (
      await createUserAttribute({ db }, owner, { workspaceId, key: "region", type: "text" })
    ).id;
    await setAttributeGrant({ db }, owner, {
      workspaceId,
      attributeId: regionId,
      subject: { userId: editor.userId },
      grant: { all: false, values: ["norte"] },
    });
    await setDatasetAccess({ db }, owner, {
      workspaceId,
      datasetId: created.id,
      rows: [{ column: "region", attributeId: regionId }],
      columns: [],
    });
    const ask = () =>
      estimateQuery(deps, editor, workspaceId, {
        target: { kind: "dataset", datasetId: created.id, source: "published" },
        params: {},
      });
    // What the source estimates is from before the filter: the number does not come out, the
    // question does.
    sized = { bytesRead: 100 * MB - 1, rows: 7 };
    expect(await ask()).toMatchObject({
      kind: "estimated",
      bytesRead: null,
      rows: null,
      withheld: true,
      confirmReadBytes: 100 * MB,
      overConfirm: false,
    });
    sized = { bytesRead: 100 * MB, rows: 7 };
    expect(await ask()).toMatchObject({ bytesRead: null, withheld: true, overConfirm: true });
    // To whoever has no row filter the number arrives.
    await setAttributeGrant({ db }, owner, {
      workspaceId,
      attributeId: regionId,
      subject: { userId: owner.userId },
      grant: { all: true },
    });
    expect(
      await estimateQuery(deps, owner, workspaceId, {
        target: { kind: "dataset", datasetId: created.id, source: "published" },
        params: {},
      }),
    ).toMatchObject({ bytesRead: 100 * MB, withheld: false, overConfirm: true });
    expect(sample.activity.queries).toBe(0);
  });

  it("quitar el umbral lo deja sin avisar, y el de una conexión no es el de otra", async () => {
    await threshold(sizedConnection, 1);
    await threshold(billed, null);
    sized = { bytesRead: 10 * MB };
    expect(await told()).toMatchObject({ overConfirm: true });
    expect(await told(billed)).toMatchObject({ confirmReadBytes: null, overConfirm: false });
    await threshold(sizedConnection, null);
    expect(await told()).toMatchObject({ confirmReadBytes: null, overConfirm: false });
  });
});

/** An owner for the test's other workspace. */
async function asOwnerOf(space: string): Promise<Actor> {
  return addMember(
    db,
    space,
    (await insertUser(db, `olga-${uuidv7()}@ejemplo.test`)).id,
    OWNER_ROLE,
  );
}
