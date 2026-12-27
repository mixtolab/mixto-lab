/**
 * Retención del historial, limpieza de subidas por la cola y la lista de acciones de auditoría de
 * F1 (tarea 19 de F1, ADR 0043). Todo con la base de verdad y por el punto de entrada de las
 * tareas (`handleTick`), que es por donde corre en producción: la condición de la tarea es que
 * cada acción aparezca en la auditoría y que la limpieza corra por la cola.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  AUDIT_ACTIONS,
  createLogger,
  createSecretBox,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import {
  type Database,
  fileUpload,
  job,
  jobRun,
  listAudit,
  materialization,
  queryRun,
  queryRunPruneDay,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { createDiskFileStore, createPostgresCache, type FileStore } from "@mixto/platform";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import { refreshCatalog } from "./catalog";
import { createConnection, testConnection } from "./connections";
import { sweepStaleUploads } from "./files";
import type { QueryJobDeps } from "./query-jobs";
import { fingerprintKey } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomyTestGuard } from "./test-helpers";
import { handleTick } from "./tick";

const SECRET = "secreto-de-tareas-inventado-para-pruebas";
const DAY = 24 * 3600_000;
const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

let t: TestDatabase;
let db: Database;
let dir: string;
let files: FileStore;
let workspaceId: string;
let owner: Actor;
let connectionId: string;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

const registry = () => {
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([createSampleSource()]));
  return registry;
};
const connectionDeps = () => ({
  db,
  box,
  registry: registry(),
  network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
  logger: createLogger({ level: "error", sink: () => {} }),
  testGuard: roomyTestGuard(db),
});

beforeEach(async () => {
  // Cada prueba parte con las tareas sin correr: la primera llamada las toma todas.
  await db.execute(sql`truncate job_run, job cascade`);
  dir = await mkdtemp(join(tmpdir(), "mixto-retention-"));
  files = createDiskFileStore(dir);
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  owner = await addMember(
    db,
    workspaceId,
    (await insertUser(db, `ana-${uuidv7()}@ejemplo.test`)).id,
    OWNER_ROLE,
  );
  connectionId = (
    await createConnection(connectionDeps(), owner, {
      workspaceId,
      name: "Tienda",
      connectorId: "memory-sql",
      config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
    })
  ).id;
  return async () => {
    await rm(dir, { recursive: true, force: true });
  };
});

/** Lo que necesita la cola de la app; solo la base, el almacén y el registro importan aquí. */
function queryJobs(): QueryJobDeps {
  return {
    ...connectionDeps(),
    limits: {
      maxRows: 1000,
      timeoutMs: 10_000,
      maxResultBytes: 1024 * 1024,
      maxBytesRead: 10 ** 9,
    },
    concurrency: { maxConcurrent: 4, maxWaiting: 64, maxWaitMs: 20_000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    files,
    jobTimeoutMs: 60_000,
    resultTtlMs: 3600_000,
    resident: false,
  };
}

const tick = (extra: { queryRunRetentionDays?: number } = {}) =>
  handleTick(`Bearer ${SECRET}`, {
    db,
    cache: createPostgresCache(db),
    files,
    secret: SECRET,
    logger: createLogger({ level: "error", sink: () => {} }),
    queryJobs,
    ...extra,
  });

/**
 * La limpieza deja su fila de auditoría cuando el día termina (ADR 0116). Para ver la fila, la
 * prueba corre el día un paso atrás, como si hubiera pasado la medianoche del espacio, y pide otra
 * llamada del programador: sigue siendo la cola la que cierra el día.
 */
async function nextDay(extra: { queryRunRetentionDays?: number } = {}) {
  await db.execute(sql`update query_run_prune_day set day = day - 1`);
  await db.execute(sql`update job set next_run_at = now() - interval '1 minute'`);
  return tick(extra);
}
const pendingDays = async (onWorkspace = workspaceId) =>
  db.select().from(queryRunPruneDay).where(eq(queryRunPruneDay.workspaceId, onWorkspace));

const audit = async (action: string) =>
  (await listAudit(db, { workspaceId, action }, { limit: 200 })).rows.reverse();
const runsOf = async (kind: string) =>
  db
    .select({ status: jobRun.status })
    .from(jobRun)
    .innerJoin(job, eq(job.id, jobRun.jobId))
    .where(eq(job.kind, kind));

/** Una ejecución del historial con la edad que se pida. */
async function insertRun(ageMs: number, onWorkspace = workspaceId, count = 1) {
  await db.execute(sql`
    insert into query_run (id, workspace_id, origin, status, duration_ms, created_at)
    select gen_random_uuid(), ${onWorkspace}, 'editor', 'succeeded', 5, now() - ${ageMs} * interval '1 millisecond'
    from generate_series(1, ${count})`);
}
const countRuns = async (onWorkspace = workspaceId) =>
  (
    await db
      .select({ n: sql<number>`count(*)::int` })
      .from(queryRun)
      .where(eq(queryRun.workspaceId, onWorkspace))
  )[0]?.n ?? 0;

describe("la retención del historial de ejecuciones", () => {
  it("por defecto son 90 días: se va lo de 91, queda lo de 89, y la limpieza corrió por la cola", async () => {
    await insertRun(91 * DAY);
    await insertRun(89 * DAY);
    expect(await countRuns()).toBe(2);

    const outcome = await tick({ queryRunRetentionDays: 90 });
    expect(outcome.status).toBe(200);
    expect(await countRuns()).toBe(1);
    const [left] = await db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId));
    expect(Date.now() - (left?.createdAt.getTime() ?? 0)).toBeLessThan(90 * DAY);

    // Corrió como una tarea de la cola: tiene su corrida en `job_run`.
    expect(await runsOf("housekeeping")).toEqual([{ status: "succeeded" }]);
    // El precalentado y la limpieza de subidas son tareas de la misma cola.
    expect(await runsOf("query.prewarm")).toEqual([{ status: "succeeded" }]);
    // El día sigue abierto: la suma queda guardada y la auditoría todavía no tiene fila.
    expect(await pendingDays()).toMatchObject([{ runs: 1, retentionDays: 90 }]);
    expect(await audit("query_run.pruned")).toHaveLength(0);
    // Al terminar el día, una fila sin autor con el total.
    await nextDay({ queryRunRetentionDays: 90 });
    expect(await pendingDays()).toHaveLength(0);
    expect(await audit("query_run.pruned")).toMatchObject([
      { actorId: null, entityType: "query_run", after: { runs: 1, retentionDays: 90 } },
    ]);
  });

  it("es configurable: con 30 días se va lo de 40 y queda lo de 20", async () => {
    await insertRun(40 * DAY);
    await insertRun(20 * DAY);
    await tick({ queryRunRetentionDays: 30 });
    expect(await countRuns()).toBe(1);
    await nextDay({ queryRunRetentionDays: 30 });
    expect(await audit("query_run.pruned")).toMatchObject([
      { after: { runs: 1, retentionDays: 30 } },
    ]);
  });

  it("sin nada vencido no toca nada ni deja fila de auditoría", async () => {
    await insertRun(10 * DAY, workspaceId, 3);
    await tick({ queryRunRetentionDays: 90 });
    expect(await countRuns()).toBe(3);
    expect(await pendingDays()).toHaveLength(0);
    await nextDay({ queryRunRetentionDays: 90 });
    expect(await audit("query_run.pruned")).toHaveLength(0);
  });

  it("borra por espacio, cada uno con su fila, y más de un lote en una sola limpieza", async () => {
    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    await insertRun(100 * DAY, workspaceId, 5200);
    await insertRun(100 * DAY, other, 3);
    await insertRun(1 * DAY, other, 2);
    await tick({ queryRunRetentionDays: 90 });
    expect(await countRuns()).toBe(0);
    expect(await countRuns(other)).toBe(2);
    await nextDay({ queryRunRetentionDays: 90 });
    // Una sola fila por espacio con el total, aunque se borró en más de un lote.
    expect(await audit("query_run.pruned")).toMatchObject([{ after: { runs: 5200 } }]);
    const theirs = (await listAudit(db, { workspaceId: other, action: "query_run.pruned" })).rows;
    expect(theirs).toMatchObject([{ after: { runs: 3 } }]);
  });
});

describe("la limpieza de subidas vencidas por la cola", () => {
  const insertUpload = async (ageMs: number, tableName: string | null = null) => {
    const id = uuidv7();
    await db.insert(fileUpload).values({
      id,
      workspaceId,
      connectionId,
      fileName: "ventas.csv",
      sizeBytes: 10,
      partSize: 10,
      partCount: 1,
      status: tableName === null ? "uploading" : "stored",
      ...(tableName === null
        ? {}
        : {
            sha256: "a".repeat(64),
            tableName,
            load: { schemaVersion: 1 },
          }),
      createdAt: new Date(Date.now() - ageMs),
    });
    const key = `uploads/${workspaceId}/${id}/part-000000.bin`;
    await files.put(key, new Uint8Array([1, 2, 3]));
    return { id, key };
  };

  it("quita la vencida y sus trozos, deja la reciente y la ya cargada, y anota cada una", async () => {
    const stale = await insertUpload(25 * 3600_000);
    const fresh = await insertUpload(2 * 3600_000);
    const loaded = await insertUpload(30 * 3600_000, "ventas");

    await tick();
    const left = await db
      .select({ id: fileUpload.id })
      .from(fileUpload)
      .where(eq(fileUpload.workspaceId, workspaceId));
    expect(left.map((row) => row.id).sort()).toEqual([fresh.id, loaded.id].sort());
    expect(await files.get(stale.key)).toBeUndefined();
    expect(await files.get(fresh.key)).toBeDefined();
    expect(await files.get(loaded.key)).toBeDefined();

    expect(await audit("file_upload.expired")).toMatchObject([
      {
        actorId: null,
        entityType: "file_upload",
        entityId: stale.id,
        after: { connectionId, status: "uploading", sizeBytes: 10 },
      },
    ]);
    expect(await runsOf("file_upload.sweep")).toEqual([{ status: "succeeded" }]);
  });

  // Revisión de la tarea 19 (propuesta): la limpieza no quita los trozos de una subida mientras
  // se está cargando. La subida que se carga no lleva `table_name` hasta el final, y desde fuera
  // no se distingue de una abandonada.
  describe("con una carga en curso", () => {
    const quiet = createLogger({ level: "error", sink: () => {} });
    const sweep = () => sweepStaleUploads({ db, files, logger: quiet });
    const loading = (onConnection: string, startedMsAgo: number) =>
      db.insert(materialization).values({
        workspaceId,
        connectionId: onConnection,
        tableName: `en_curso_${uuidv7().slice(-6)}`,
        status: "loading",
        loadId: uuidv7(),
        loadStartedAt: new Date(Date.now() - startedMsAgo),
      });
    const stillThere = async (id: string) =>
      (await db.select({ id: fileUpload.id }).from(fileUpload).where(eq(fileUpload.id, id)))
        .length === 1;

    it("no quita la subida vencida de la conexión que está cargando, ni sus trozos", async () => {
      const stale = await insertUpload(25 * 3600_000);
      await loading(connectionId, 60_000);
      expect(await sweep()).toEqual({ removed: 0, failed: 0 });
      expect(await stillThere(stale.id)).toBe(true);
      expect(await files.get(stale.key)).toBeDefined();
      expect(await audit("file_upload.expired")).toHaveLength(0);
    });

    it("una carga que pasó su plazo máximo y quedó trabada no la protege", async () => {
      const stale = await insertUpload(25 * 3600_000);
      await loading(connectionId, 60 * 60_000);
      expect(await sweep()).toEqual({ removed: 1, failed: 0 });
      expect(await stillThere(stale.id)).toBe(false);
    });

    it("la carga de otra conexión no protege a esta", async () => {
      const other = (
        await createConnection(connectionDeps(), owner, {
          workspaceId,
          name: "Otra tienda",
          connectorId: "memory-sql",
          config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
        })
      ).id;
      const stale = await insertUpload(25 * 3600_000);
      await loading(other, 60_000);
      expect(await sweep()).toEqual({ removed: 1, failed: 0 });
      expect(await stillThere(stale.id)).toBe(false);
    });
  });

  it("la tarea no corre dos veces dentro de la misma hora", async () => {
    await tick();
    const stale = await insertUpload(25 * 3600_000);
    await tick();
    // Todavía no toca de nuevo: la subida vencida sigue, hasta el turno siguiente.
    const [row] = await db.select().from(fileUpload).where(eq(fileUpload.id, stale.id));
    expect(row).toBeDefined();
    expect(await runsOf("file_upload.sweep")).toHaveLength(1);
  });
});

describe("la lista de acciones de auditoría de F1", () => {
  it("probar una conexión y leer su catálogo dejan su fila, con el autor y sin datos de la fuente", async () => {
    const target = { workspaceId, connectionId };
    expect((await testConnection(connectionDeps(), owner, target)).ok).toBe(true);
    await refreshCatalog(connectionDeps(), owner, target);

    expect(await audit("connection.tested")).toMatchObject([
      {
        actorId: owner.userId,
        entityType: "connection",
        entityId: connectionId,
        after: { ok: true },
      },
    ]);
    const [refreshed] = await audit("connection.catalog_refreshed");
    expect(refreshed).toMatchObject({ actorId: owner.userId, entityId: connectionId });
    expect(Object.keys(refreshed?.after as object).sort()).toEqual(["resources", "truncated"]);
    // Ni la contraseña ni la dirección de la fuente salen en la auditoría.
    const everything = JSON.stringify((await listAudit(db, { workspaceId }, { limit: 200 })).rows);
    expect(everything).not.toContain(SAMPLE_PASSWORD);
  });

  it("una prueba que falla también queda, con ok en falso", async () => {
    const broken = await createConnection(connectionDeps(), owner, {
      workspaceId,
      name: "Caída",
      connectorId: "memory-sql",
      config: { host: SAMPLE_HOST, port: 7999, user: "lectora", password: SAMPLE_PASSWORD },
    });
    const report = await testConnection(connectionDeps(), owner, {
      workspaceId,
      connectionId: broken.id,
    });
    expect(report.ok).toBe(false);
    const rows = await audit("connection.tested");
    expect(rows.find((row) => row.entityId === broken.id)).toMatchObject({ after: { ok: false } });
  });

  it("cada acción de la lista cerrada tiene su texto en español y en inglés", () => {
    const texts = (messages: typeof es) => Object.keys(messages.settings.audit.actions).sort();
    const keys = AUDIT_ACTIONS.map((action) => action.replaceAll(".", "_")).sort();
    expect(texts(es)).toEqual(keys);
    expect(texts(en as typeof es)).toEqual(keys);
  });

  it("las acciones nuevas de la tarea 19 están todas en la lista", () => {
    for (const action of [
      "cache.invalidated",
      "connection.tested",
      "connection.catalog_refreshed",
      "dataset.prewarm_changed",
      "query_run.pruned",
      "file_upload.expired",
    ]) {
      expect(AUDIT_ACTIONS as readonly string[]).toContain(action);
    }
  });

  it("probar una conexión sin permiso no deja fila", async () => {
    const viewer = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `vera-${uuidv7()}@ejemplo.test`)).id,
      "viewer",
    );
    await expect(
      testConnection(connectionDeps(), viewer, { workspaceId, connectionId }),
    ).rejects.toThrow();
    expect(await audit("connection.tested")).toHaveLength(0);
  });
});
