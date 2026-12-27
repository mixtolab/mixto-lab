/**
 * Datasets guardados (F4 tarea 3, ADR 0269) de punta a punta: la base de verdad, el almacén de
 * verdad y una fuente de mentira que cuenta cuántas consultas recibe y a la que se le puede cortar
 * la entrega a la mitad.
 *
 * Primero la condición de la tarea: un refresco que falla a la mitad deja sirviendo la versión
 * anterior. Después lo que la hace cierta: el cambio de una vez, quién gana entre dos refrescos, los
 * límites, la frescura, el acceso por persona y la limpieza. Personas y ventas son inventadas.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnectorRegistry, type ResultCursor } from "@mixto/connectors";
import {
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
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import {
  auditLog,
  closeDatabase,
  createDatabase,
  type Database,
  dataset,
  datasetCopy,
  datasetSaved,
  queryRun,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase, testDatabaseAdminUrl } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createPostgresMaterializationStore,
  createResultCache,
  type FileStore,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { createManualClock, type ManualClock } from "@mixto/platform/testing";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setDatasetCachePolicy } from "./cache-settings";
import { createConnection, updateConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import {
  createDataset,
  deleteDataset,
  openDraft,
  publishVersion,
  saveDraft,
  saveVersion,
} from "./datasets";
import {
  copyDataset,
  fingerprintKey,
  type QueryRunRequest,
  type QueryRunResponse,
  runQuery,
} from "./query-run";
import { copyTableOf, savedPlaceOf } from "./saved-copy";
import {
  DEFAULT_SAVED,
  getSavedDataset,
  refreshSavedDataset,
  type SavedDatasetDeps,
  type SavedProgress,
  type SavedSettings,
  setSavedDataset,
  sweepSavedCopies,
} from "./saved-datasets";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const MB = 1024 * 1024;
const COLUMNS = [
  { name: "id", type: "integer" as const },
  { name: "region", type: "text" as const },
  { name: "monto", type: "decimal" as const },
];
const FIRST_ROWS = [
  [3, "sur", "10.50"],
  [1, "norte", "20.25"],
  [2, "norte", "30.00"],
];
const NEXT_ROWS = [
  [9, "norte", "1.00"],
  [8, "sur", "2.00"],
  [7, "sur", "3.00"],
  [6, "centro", "4.00"],
];
const VIEWER_SQL = 'select * from "tienda"."ventas" where "region" = {{user.email}}';
const NORTH_SQL = `select * from "tienda"."ventas" where "region" = 'norte'`;
const ZONE_SQL = `select * from "tienda"."ventas" where 'A' < {{workspace.timezone}}`;
const SALES_SQL = 'select * from "tienda"."ventas"';

let t: TestDatabase;
let db: Database;
let store: PostgresMaterializationStore;
let folder: string;
let files: FileStore;
let clock: ManualClock;
let source: MemorySource;
/** Lo que hay hoy en la fuente. */
let rows: readonly (readonly unknown[])[];
/** Lo que hace la fuente después de cada lote. Sin nada, entrega y ya. */
let afterBatch: ((batch: number) => Promise<void>) | undefined;
let deps: SavedDatasetDeps;
let workspaceId: string;
let ana: Actor;
/** Edita datasets, pero solo ve el norte. */
let beto: Actor;
let connectionId: string;
let datasetId: string;
const roles = new Set<string>();

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  store = createPostgresMaterializationStore({
    pool: db.$client,
    databaseUrl: t.url,
    roleSecret: new Uint8Array(randomBytes(32)),
    readerPoolMax: 2,
    logger: createLogger({ sink: () => {} }),
  });
  folder = await mkdtemp(join(tmpdir(), "mixto-guardados-"));
  files = createDiskFileStore(folder);
});

afterAll(async () => {
  await store?.close();
  await t?.drop();
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  for (const role of roles) await admin.execute(sql.raw(`drop role if exists "${role}"`));
  await closeDatabase(admin);
  await rm(folder, { recursive: true, force: true });
});

/** El conector de mentira, entregando de a una fila y con `afterBatch` después de cada una. */
function watchedConnector() {
  const connector = createMemorySqlConnector([source]);
  return {
    ...connector,
    async open(...args: Parameters<typeof connector.open>) {
      const session = await connector.open(...args);
      const { execute } = session;
      if (execute === undefined) return session;
      return {
        ...session,
        async execute(...[request, call]: Parameters<typeof execute>): Promise<ResultCursor> {
          const cursor = await execute.call(
            session,
            { ...request, limits: { ...request.limits, maxBatchRows: 1 } },
            call,
          );
          let batches = 0;
          return {
            columns: cursor.columns,
            stats: () => cursor.stats(),
            close: () => cursor.close(),
            async next() {
              if (batches > 0) await afterBatch?.(batches);
              batches += 1;
              return cursor.next();
            },
          };
        },
      };
    },
  };
}

beforeEach(async () => {
  await db.execute(sql`truncate cache_entry`);
  clock = createManualClock(new Date("2031-06-10T12:00:00.000Z"));
  rows = FIRST_ROWS;
  afterBatch = undefined;
  source = createSampleSource({
    tables: [
      {
        path: ["tienda", "ventas"],
        kind: "table",
        columns: COLUMNS,
        get rows() {
          return rows;
        },
      },
    ],
  });
  const registry = createConnectorRegistry();
  registry.register(watchedConnector());
  const cache = createPostgresCache(db, { now: clock.now });
  deps = {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
    store,
    limits: { maxRows: 1000, timeoutMs: 10_000, maxResultBytes: MB, maxBytesRead: 10 ** 9 },
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 5000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    queryCache: {
      results: createResultCache({
        cache,
        files,
        inlineMaxBytes: 256 * 1024,
        maxAgeMs: 30 * 24 * 3600_000,
        now: clock.now,
        pollMs: { min: 10, max: 50 },
      }),
      cache,
      installation: { kind: "none" },
      maxAgeMs: 30 * 24 * 3600_000,
      now: clock.now,
    },
    now: clock.now,
    ceilings: { maxRows: 1000, maxBytes: 50 * MB, workspaceBytes: 100 * MB },
    refreshTimeoutMs: 20_000,
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  roles.add((await store.placeOf(savedPlaceOf(workspaceId))).role);
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  connectionId = (
    await createConnection(roomy(deps), ana, {
      workspaceId,
      name: "Tienda",
      connectorId: "memory-sql",
      config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
    })
  ).id;
  datasetId = await newDataset("Ventas");
});

async function newDataset(name: string, query = SALES_SQL): Promise<string> {
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId,
    name,
    query,
    definition: { parameters: [], columns: [] },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  return created.id;
}

/** Publica una versión con otro texto, como quien edita y guarda. */
async function publishOther(query = NORTH_SQL): Promise<void> {
  const draft = await openDraft({ db }, ana, target());
  await saveDraft({ db }, ana, {
    ...target(),
    query,
    definition: { parameters: [], columns: [] },
    expectedRevision: draft.revision,
  });
  await saveVersion({ db }, ana, { ...target(), publish: true });
}

const target = (id = datasetId) => ({ workspaceId, datasetId: id });
const save = (settings: Partial<SavedSettings> = {}, id = datasetId) =>
  setSavedDataset(deps, ana, target(id), { ...DEFAULT_SAVED, enabled: true, ...settings });
const refresh = (id = datasetId, extra: { signal?: AbortSignal } = {}) =>
  refreshSavedDataset(deps, ana, { ...target(id), ...extra });
const view = (id = datasetId) => getSavedDataset(deps, ana, target(id));
const ask = (
  actor: Actor = ana,
  extra: Partial<QueryRunRequest> = {},
  id = datasetId,
): Promise<QueryRunResponse> =>
  runQuery(deps, actor, workspaceId, {
    target: { kind: "dataset", datasetId: id, source: "published" },
    params: {},
    origin: "page",
    ...extra,
  });
const ids = (result: { rows: readonly (readonly unknown[])[] }) => result.rows.map((row) => row[0]);
const copies = () => db.select().from(datasetCopy).where(eq(datasetCopy.workspaceId, workspaceId));
/** Las tablas que hay de verdad en el lugar de los datasets de este espacio. */
async function tables(): Promise<string[]> {
  const { schema } = await store.placeOf(savedPlaceOf(workspaceId));
  const found = await db.execute<{ name: string }>(
    sql`select tablename as name from pg_tables where schemaname = ${schema} order by 1`,
  );
  return found.rows.map((row) => row.name);
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { code: error.code, reason: error.details.reason };
  }
  throw new Error("expected an error");
}

/** Una puerta: quien espera pasa cuando la prueba la abre. */
function gate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

describe("la condición de la tarea: un refresco que falla a la mitad deja sirviendo la anterior", () => {
  it("la fuente se corta después de entregar filas, y todos siguen viendo la copia de antes", async () => {
    await save();
    await refresh();
    const before = await ask();
    expect(ids(before)).toEqual([3, 1, 2]);
    const [kept] = await copies();

    rows = NEXT_ROWS;
    let delivered = 0;
    afterBatch = async (batch) => {
      delivered = batch;
      if (batch === 2) throw new Error("la fuente se cayó");
    };
    await expect(refresh()).rejects.toThrow();
    // Falló de verdad a la mitad: ya habían llegado dos lotes de los cuatro.
    expect(delivered).toBe(2);

    afterBatch = undefined;
    const asked = source.activity.queries;
    const after = await ask();
    expect(after.rows).toEqual(before.rows);
    expect(after.saved?.readAt).toEqual(before.saved?.readAt);
    // Y no porque se haya ido a la fuente: sale de la misma copia.
    expect(source.activity.queries).toBe(asked);
    expect(await copies()).toEqual([kept]);
    expect(await tables()).toEqual([copyTableOf(kept?.id ?? "")]);

    // El dataset dice que falló, y se puede volver a intentar.
    const state = await view();
    expect(state.refreshing).toBeNull();
    expect(state.failure?.failedAt).toBeInstanceOf(Date);
    expect(state.copy).toMatchObject({ rowCount: 3, outdated: null });
    await refresh();
    expect(ids(await ask())).toEqual([9, 8, 7, 6]);
    expect((await view()).failure).toBeNull();
  });

  it("si falla al poner la copia, con todas las filas ya escritas, tampoco cambia nada", async () => {
    await save();
    await refresh();
    rows = NEXT_ROWS;
    const broken: SavedDatasetDeps = {
      ...deps,
      store: {
        ...store,
        dialect: store.dialect,
        openSession: store.openSession.bind(store),
        dropTable: store.dropTable.bind(store),
        replaceTable: (request) =>
          store.replaceTable({
            ...request,
            account: async (tx, loaded) => {
              await request.account?.(tx, loaded);
              throw new Error("la base se cayó antes de confirmar");
            },
          }),
      },
    };
    await expect(refreshSavedDataset(broken, ana, target())).rejects.toThrow();
    expect(ids(await ask())).toEqual([3, 1, 2]);
    expect(await copies()).toHaveLength(1);
    expect(await tables()).toHaveLength(1);
    expect((await view()).copy).toMatchObject({ rowCount: 3 });
  });

  it("quien lee durante el refresco ve la anterior entera; al terminar, la nueva entera", async () => {
    await save();
    await refresh();
    rows = NEXT_ROWS;
    const half = gate();
    const go = gate();
    afterBatch = async (batch) => {
      if (batch !== 2) return;
      half.open();
      await go.opened;
    };
    const running = refresh();
    await half.opened;
    expect(ids(await ask())).toEqual([3, 1, 2]);
    expect((await view()).refreshing?.startedAt).toBeInstanceOf(Date);
    go.open();
    await running;
    expect(ids(await ask())).toEqual([9, 8, 7, 6]);
    // La anterior ya no ocupa lugar.
    expect(await copies()).toHaveLength(1);
    expect(await tables()).toHaveLength(1);
  });

  it("si el proceso se cae a la mitad, la anterior sigue y el turno vence solo", async () => {
    await save();
    await refresh();
    // Lo que deja un proceso que se cayó: el turno tomado y nadie que lo suelte.
    await db
      .update(datasetSaved)
      .set({
        loadId: uuidv7(),
        loadStartedAt: sql`now() - interval '1 hour'`,
        loadExpiresAt: sql`now() + interval '1 hour'`,
      })
      .where(eq(datasetSaved.datasetId, datasetId));
    expect(ids(await ask())).toEqual([3, 1, 2]);
    expect(await failure(refresh())).toEqual({ code: "conflict", reason: "refresh_running" });
    await db
      .update(datasetSaved)
      .set({ loadExpiresAt: sql`now() - interval '1 second'` })
      .where(eq(datasetSaved.datasetId, datasetId));
    expect((await view()).refreshing).toBeNull();
    rows = NEXT_ROWS;
    await refresh();
    expect(ids(await ask())).toEqual([9, 8, 7, 6]);
  });
});

/** Beto pasa a ver solo el norte, y Ana todo. */
async function limitBeto(): Promise<void> {
  const attribute = await createUserAttribute({ db }, ana, {
    workspaceId,
    key: "region",
    type: "text",
  });
  const grant = (userId: string, value: { all: true } | { all: false; values: string[] }) =>
    setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: attribute.id,
      subject: { userId },
      grant: value,
    });
  await grant(ana.userId, { all: true });
  await grant(beto.userId, { all: false, values: ["norte"] });
  await setDatasetAccess({ db }, ana, {
    ...target(),
    rows: [{ column: "region", attributeId: attribute.id }],
    columns: [],
  });
}

describe("quien no recibe todas las filas", () => {
  it("no se le dice cuántas hay ni cuánto ocupan, tampoco desde otro dataset del espacio", async () => {
    const other = await newDataset("Otras ventas");
    await save();
    await refresh();
    expect((await getSavedDataset(deps, beto, target())).copy).toMatchObject({
      rowCount: 3,
      sizesWithheld: false,
    });
    await limitBeto();
    const seen = await getSavedDataset(deps, beto, target());
    expect(ids(await ask(beto))).toEqual([1, 2]);
    expect(seen.copy).toMatchObject({ rowCount: null, bytes: null, sizesWithheld: true });
    expect(seen.workspaceBytesUsed).toBeNull();
    expect((await getSavedDataset(deps, beto, target(other))).workspaceBytesUsed).toBeNull();
    const whole = await view();
    expect(whole.copy).toMatchObject({ rowCount: 3, sizesWithheld: false });
    expect(whole.workspaceBytesUsed).toBeGreaterThan(0);
    // Tampoco queda en la auditoría, que lee quien administra aunque no vea los datos.
    const entries = await db
      .select({ after: auditLog.after })
      .from(auditLog)
      .where(
        and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, "dataset.saved_refreshed")),
      );
    expect(entries).toEqual([{ after: { version: 1 } }]);
  });

  it("no cambia el modo ni refresca, y la copia de los demás queda como estaba", async () => {
    await save({ fallback: "unavailable" });
    await refresh();
    expect((await getSavedDataset(deps, beto, target())).mayChange).toBe(true);
    await limitBeto();
    expect((await getSavedDataset(deps, beto, target())).mayChange).toBe(false);
    expect((await view()).mayChange).toBe(true);
    const restricted = { code: "forbidden", reason: "data_access_restricted" };
    for (const enabled of [false, true]) {
      const change = setSavedDataset(deps, beto, target(), { ...DEFAULT_SAVED, enabled });
      expect(await failure(change)).toEqual(restricted);
    }
    expect(await failure(refreshSavedDataset(deps, beto, target()))).toEqual(restricted);
    expect(ids(await ask())).toEqual([3, 1, 2]);
    expect((await view()).settings).toMatchObject({ enabled: true, fallback: "unavailable" });
  });
});

describe("lo que cambia mientras se copia", () => {
  /** Un refresco detenido después del primer lote; al soltarlo, dice cómo falló. */
  async function halfway() {
    const entered = gate();
    const go = gate();
    afterBatch = async (batch) => {
      if (batch !== 1) return;
      entered.open();
      await go.opened;
    };
    const running = failure(refresh());
    await Promise.race([entered.opened, running]);
    afterBatch = undefined;
    return () => {
      go.open();
      return running;
    };
  }
  const outdated = { code: "conflict", reason: "refresh_outdated" };

  it("volver a la versión anterior: la copia que vuelve a valer no se cambia por la nueva", async () => {
    await save({ fallback: "unavailable" });
    await refresh();
    const [kept] = await copies();
    const [first] = await db
      .select({ id: dataset.publishedVersionId })
      .from(dataset)
      .where(eq(dataset.id, datasetId));
    await publishOther();
    const finish = await halfway();
    await publishVersion({ db }, ana, { ...target(), versionId: first?.id ?? "" });
    expect(ids(await ask())).toEqual([3, 1, 2]);
    expect(await finish()).toEqual(outdated);
    expect(ids(await ask())).toEqual([3, 1, 2]);
    expect(await copies()).toEqual([kept]);
    expect(await tables()).toEqual([copyTableOf(kept?.id ?? "")]);
    expect((await view()).failure).toMatchObject({ reason: "refresh_outdated" });
  });

  it.each([
    ["publican otra versión", () => publishOther()],
    [
      "cambia la conexión",
      () =>
        updateConnection(roomy(deps), ana, {
          workspaceId,
          connectionId,
          name: "Tienda",
          config: { host: SAMPLE_HOST, port: 7000, user: "editora", password: SAMPLE_PASSWORD },
        } as Parameters<typeof updateConnection>[2]),
    ],
    [
      "cambia la zona horaria que la consulta usa",
      () =>
        db.update(workspace).set({ timezone: "Asia/Tokyo" }).where(eq(workspace.id, workspaceId)),
    ],
  ])("si %s, no se pone y lo dice; el siguiente sí", async (_name, change) => {
    await publishOther(ZONE_SQL);
    await save();
    const finish = await halfway();
    await change();
    expect(await finish()).toEqual(outdated);
    expect(await copies()).toEqual([]);
    expect(await tables()).toEqual([]);
    await refresh();
    expect((await view()).copy).toMatchObject({ outdated: null });
    expect((await view()).failure).toBeNull();
  });
});

describe("leer la copia", () => {
  it("no va a la fuente, respeta el orden y los tipos, y dice de cuándo es", async () => {
    const live = await ask();
    expect(live.saved).toBeNull();
    await save();
    // Encendido pero sin copia: se consulta en vivo, que es lo elegido de partida.
    expect((await ask()).saved).toBeNull();
    await refresh();
    const asked = source.activity.queries;
    clock.advance(60_000);
    rows = NEXT_ROWS;
    const read = await ask();
    expect(source.activity.queries).toBe(asked);
    expect(read.rows).toEqual(live.rows);
    expect(read.columns.map(({ name, type }) => ({ name, type }))).toEqual(
      live.columns.map(({ name, type }) => ({ name, type })),
    );
    expect(read.saved).toEqual({
      readAt: new Date("2031-06-10T12:00:00.000Z"),
      expectedSeconds: null,
      late: false,
    });
  });

  it("aplica a cada persona su política, y una regla nueva vale sin refrescar", async () => {
    await save();
    await refresh();
    await limitBeto();
    const asked = source.activity.queries;
    expect(ids(await ask(ana))).toEqual([3, 1, 2]);
    expect(ids(await ask(beto))).toEqual([1, 2]);
    expect(source.activity.queries).toBe(asked);
    // Y copiar pide ver toda la conexión: quien solo ve el norte no puede refrescar.
    expect((await failure(refreshSavedDataset(deps, beto, target()))).code).toBe("forbidden");
  });

  it("con caché, un refresco se ve al tiro: la entrada es de la copia, no del dataset", async () => {
    await setDatasetCachePolicy({ db, installation: { kind: "none" } }, ana, target(), {
      kind: "duration",
      seconds: 3600,
    });
    await save();
    await refresh();
    expect((await ask()).origin).toBe("source");
    expect((await ask()).origin).toBe("cache");
    rows = NEXT_ROWS;
    await refresh();
    expect(ids(await ask())).toEqual([9, 8, 7, 6]);
  });

  it("si la tabla ya no está, se vuelve a la fuente y no falla", async () => {
    await save();
    await refresh();
    const [copy] = await copies();
    await store.dropTable(savedPlaceOf(workspaceId), copyTableOf(copy?.id ?? ""));
    const read = await ask();
    expect(ids(read)).toEqual([3, 1, 2]);
    expect(read.saved).toBeNull();
  });
});

describe("cuándo una copia deja de valer", () => {
  it("al publicar otra versión: no se lee la vieja, y la pantalla dice por qué", async () => {
    await save();
    await refresh();
    await publishOther();
    expect(ids(await ask())).toEqual([1, 2]);
    expect((await view()).copy?.outdated).toBe("version");
    await refresh();
    expect((await view()).copy?.outdated).toBeNull();
  });

  it("al volver a publicar la versión de la copia, vuelve a valer", async () => {
    await save();
    await refresh();
    const [first] = await db
      .select({ id: dataset.publishedVersionId })
      .from(dataset)
      .where(eq(dataset.id, datasetId));
    await publishOther();
    expect((await ask()).saved).toBeNull();
    await publishVersion({ db }, ana, { ...target(), versionId: first?.id ?? "" });
    expect((await ask()).saved).not.toBeNull();
  });

  it("al cambiar la conexión o la zona horaria del espacio", async () => {
    await save();
    await refresh();
    await db.update(workspace).set({ timezone: "Asia/Tokyo" }).where(eq(workspace.id, workspaceId));
    // La consulta no usa la zona horaria: la copia sigue valiendo.
    expect((await ask()).saved).not.toBeNull();
    await updateConnection(roomy(deps), ana, {
      workspaceId,
      connectionId,
      name: "Tienda",
      config: { host: SAMPLE_HOST, port: 7000, user: "editora", password: SAMPLE_PASSWORD },
    } as Parameters<typeof updateConnection>[2]);
    expect((await ask()).saved).toBeNull();
    expect((await view()).copy?.outdated).toBe("source");
  });

  it("elegir que no se consulte en vivo: sin copia que valga, falla con su motivo", async () => {
    await save({ fallback: "unavailable" });
    const asked = source.activity.queries;
    expect(await failure(ask())).toEqual({ code: "conflict", reason: "saved_copy_missing" });
    expect(source.activity.queries).toBe(asked);
    await refresh();
    expect((await ask()).saved).not.toBeNull();
  });
});

describe("límites", () => {
  it("una fila de más y no se guarda nada; la anterior queda", async () => {
    await save({ maxRows: 3 });
    await refresh();
    rows = NEXT_ROWS;
    expect((await failure(refresh())).reason).toBe("too_many_rows");
    expect(ids(await ask())).toEqual([3, 1, 2]);
    expect((await view()).failure).toMatchObject({ reason: "too_many_rows" });
  });

  it("lo que ocupa el dataset y lo que ocupan todos los del espacio son dos límites distintos", async () => {
    await save({ maxBytes: 1024 });
    expect((await failure(refresh())).reason).toBe("saved_too_large");
    await save({ maxBytes: null });
    await refresh();
    const used = (await view()).workspaceBytesUsed ?? Number.NaN;
    expect(used).toBeGreaterThan(0);

    const second = await newDataset("Ventas otra vez");
    deps = { ...deps, ceilings: { ...deps.ceilings, workspaceBytes: used + 1024 } };
    await save({}, second);
    expect((await failure(refresh(second))).reason).toBe("saved_space_full");
    // La copia que se reemplaza no cuenta dos veces: el primero se sigue pudiendo refrescar.
    await refresh();
    expect((await view()).workspaceBytesUsed).toBe(used);
  });

  it("dos refrescos a la vez no se pasan juntos del límite del espacio", async () => {
    await save();
    await refresh();
    const used = (await view()).workspaceBytesUsed ?? Number.NaN;
    const second = await newDataset("Segundo");
    const third = await newDataset("Tercero");
    await save({}, second);
    await save({}, third);
    // Cabe uno más, no dos.
    deps = { ...deps, ceilings: { ...deps.ceilings, workspaceBytes: used * 2 + 1024 } };
    const both = gate();
    let waiting = 0;
    afterBatch = async (batch) => {
      if (batch !== 1) return;
      waiting += 1;
      if (waiting === 2) both.open();
      await both.opened;
    };
    const done = await Promise.allSettled([refresh(second), refresh(third)]);
    expect(done.map((one) => one.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await view()).workspaceBytesUsed).toBeLessThanOrEqual(used * 2 + 1024);
  });

  it("no deja pedir más que la instalación, ni un número que no sirve", async () => {
    for (const bad of [
      { maxRows: 1001 },
      { maxRows: 0 },
      { maxBytes: 51 * MB },
      { expectedSeconds: 1.5 },
    ]) {
      expect((await failure(save(bad))).reason).toBe("invalid_saved_limit");
    }
  });
});

describe("frescura esperada", () => {
  it("avisa cuando la copia pasó del plazo que se declaró, y la sigue sirviendo", async () => {
    await save({ expectedSeconds: 3600 });
    await refresh();
    expect((await ask()).saved?.late).toBe(false);
    clock.advance(3601 * 1000);
    expect((await ask()).saved).toMatchObject({ late: true, expectedSeconds: 3600 });
    expect((await view()).copy?.late).toBe(true);
    await refresh();
    expect((await ask()).saved?.late).toBe(false);
  });
});

describe("lo que no puede guardarse", () => {
  it("una consulta con parámetros o con variables de la persona: se dice cuáles", async () => {
    const parameters = await createDataset({ db }, ana, {
      workspaceId,
      connectionId,
      name: "Con parámetro",
      query: 'select * from "tienda"."ventas" where "region" = {{region}}',
      definition: {
        parameters: [
          {
            name: "region",
            label: null,
            required: true,
            type: "text",
            default: null,
            validation: { minLength: null, maxLength: null },
          },
        ],
        columns: [],
      },
    });
    await saveVersion({ db }, ana, { ...target(parameters.id), publish: true });
    const viewer = await newDataset("De quien mira", VIEWER_SQL);
    expect((await view(parameters.id)).blockers).toEqual({ parameters: ["region"], variables: [] });
    expect((await view(viewer)).blockers).toEqual({ parameters: [], variables: ["user.email"] });
    expect((await failure(save({}, parameters.id))).reason).toBe("saved_not_possible");
    expect((await failure(save({}, viewer))).reason).toBe("saved_not_possible");
  });

  it("publicarla después no se bloquea: rige lo elegido para cuando no hay copia", async () => {
    await save();
    await refresh();
    await publishOther(VIEWER_SQL);
    const state = await view();
    expect(state.settings.enabled).toBe(true);
    expect(state.blockers.variables).toEqual(["user.email"]);
    expect((await failure(refresh())).reason).toBe("saved_not_possible");
    expect((await ask()).saved).toBeNull();
  });
});

describe("quién gana", () => {
  it("apagarlo a mitad de un refresco: no pone la copia, y no queda nada", async () => {
    await save();
    await refresh();
    const half = gate();
    const go = gate();
    afterBatch = async (batch) => {
      if (batch !== 1) return;
      half.open();
      await go.opened;
    };
    const running = failure(refresh());
    await half.opened;
    await save({ enabled: false });
    go.open();
    expect(await running).toEqual({ code: "conflict", reason: "refresh_superseded" });
    expect(await copies()).toEqual([]);
    expect(await tables()).toEqual([]);
    const state = await view();
    expect(state).toMatchObject({ copy: null, failure: null, refreshing: null });
  });

  it("un refresco al que se le pasó el turno no pisa al que siguió", async () => {
    await save();
    const half = gate();
    const go = gate();
    let calls = 0;
    afterBatch = async (batch) => {
      if (batch !== 1) return;
      calls += 1;
      if (calls > 1) return;
      half.open();
      await go.opened;
    };
    const slow = failure(refresh());
    await half.opened;
    await db
      .update(datasetSaved)
      .set({ loadExpiresAt: sql`now() - interval '1 second'` })
      .where(eq(datasetSaved.datasetId, datasetId));
    rows = NEXT_ROWS;
    await refresh();
    go.open();
    expect((await slow).reason).toBe("refresh_superseded");
    expect(ids(await ask())).toEqual([9, 8, 7, 6]);
    expect((await view()).failure).toBeNull();
  });

  it("cortarlo no es una falla: la anterior sigue y no queda marcado", async () => {
    await save();
    await refresh();
    const stop = new AbortController();
    afterBatch = async () => stop.abort();
    expect((await failure(refresh(datasetId, { signal: stop.signal }))).reason).toBe("cancelled");
    expect((await view()).failure).toBeNull();
    expect((await view()).refreshing).toBeNull();
    expect(ids(await ask())).toEqual([3, 1, 2]);
  });

  it("sin el modo guardado no hay nada que refrescar", async () => {
    expect((await failure(refresh())).reason).toBe("not_saved");
    expect(source.activity.queries).toBe(0);
  });
});

describe("rastro y limpieza", () => {
  it("queda en la auditoría y en el historial, y avisa cuánto lleva", async () => {
    await save({ expectedSeconds: 60 });
    const seen: SavedProgress[] = [];
    await refreshSavedDataset(deps, ana, { ...target(), onProgress: (p) => seen.push(p) });
    expect(seen).toEqual([
      { phase: "waiting", rows: 0 },
      { phase: "copying", rows: 1 },
      { phase: "copying", rows: 2 },
      { phase: "copying", rows: 3 },
    ]);
    const audited = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.entityId, datasetId)));
    expect(audited.map((one) => one.action)).toEqual(
      expect.arrayContaining(["dataset.saved_changed", "dataset.saved_refreshed"]),
    );
    const [run] = await db.select().from(queryRun).where(eq(queryRun.datasetId, datasetId));
    expect(run).toMatchObject({ origin: "refresh", status: "succeeded", rowCount: 3 });
  });

  it("borrar el dataset deja la copia para la limpieza, que la quita del almacén", async () => {
    await save();
    await refresh();
    await deleteDataset({ db } as Parameters<typeof deleteDataset>[0], ana, target());
    expect(await copies()).toHaveLength(1);
    expect(await sweepSavedCopies(deps)).toMatchObject({ removed: expect.any(Number), failed: 0 });
    expect(await copies()).toEqual([]);
    expect(await tables()).toEqual([]);
  });

  it("borrarlo a mitad de un refresco: no queda ni la tabla", async () => {
    await save();
    const half = gate();
    const go = gate();
    afterBatch = async (batch) => {
      if (batch !== 1) return;
      half.open();
      await go.opened;
    };
    const running = failure(refresh());
    await half.opened;
    await deleteDataset({ db } as Parameters<typeof deleteDataset>[0], ana, target());
    go.open();
    expect((await running).reason).toBe("refresh_superseded");
    expect(await tables()).toEqual([]);
  });

  it("un dataset de otro espacio no existe", async () => {
    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    expect(
      (await failure(getSavedDataset(deps, ana, { workspaceId: other, datasetId }))).code,
    ).toMatch(/forbidden|not_found/);
  });

  it("copiar un dataset sin versión publicada se rechaza antes de abrir la fuente", async () => {
    const draft = await createDataset({ db }, ana, {
      workspaceId,
      connectionId,
      name: "Sin publicar",
      query: SALES_SQL,
      definition: { parameters: [], columns: [] },
    });
    expect((await view(draft.id)).published).toBe(false);
    await save({}, draft.id);
    expect((await failure(refresh(draft.id))).reason).toBe("not_published");
    expect(
      (
        await failure(
          copyDataset(
            deps,
            ana,
            workspaceId,
            { datasetId: draft.id, maxRows: 10, timeoutMs: 1000 },
            async () => null,
          ),
        )
      ).code,
    ).toBe("not_found");
    expect(source.activity.queries).toBe(0);
  });
});
