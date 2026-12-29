/**
 * The run history (task 30 of F1, ADR 0090), with the real database: filters, pages without losing
 * or repeating rows, who sees what, and the `error` field. The people, sources and values are made
 * up.
 */
import { randomBytes } from "node:crypto";
import { createConnectorRegistry } from "@mixto/connectors";
import {
  createLeakyConnector,
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  leaksIn,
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
import { connection, type Database, queryRun } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  RUN_HISTORY_MAX_PAGE,
  type RunHistoryDto,
  runHistoryDto,
  runHistoryQuery,
} from "@/lib/run-history-api";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, saveVersion } from "./datasets";
import {
  listQueryRuns,
  publicRunError,
  RUN_ERROR_TEXT_MAX,
  type RunHistoryFilter,
  readRunCursor,
} from "./query-history";
import { fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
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
let deps: QueryRunDeps;
let workspaceId: string;
let otherWorkspaceId: string;
/** Owner: sees the audit and the whole history. */
let ana: Actor;
/** Editor. */
let beto: Actor;
/** Editor. */
let caro: Actor;
/** Viewer only: neither edits queries nor sees the audit. */
let dani: Actor;
/** Administrator. */
let eva: Actor;
/** An editor of another workspace. */
let otra: Actor;
let plain: string;
let protectedConnection: string;
let otherConnection: string;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

beforeEach(async () => {
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([createSampleSource()]));
  registry.register(createLeakyConnector());
  deps = {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
    limits: CEILING,
    concurrency: { maxConcurrent: 8, maxWaiting: 16, maxWaitMs: 5000 },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  otherWorkspaceId = await insertWorkspace(db, `ot-${uuidv7().slice(-8)}`, "XTS");
  const person = async (name: string, role: string, space = workspaceId) =>
    addMember(
      db,
      space,
      (await insertUser(db, `${name.toLowerCase()}-${uuidv7()}@ejemplo.test`, name)).id,
      role,
    );
  ana = await person("Ana", OWNER_ROLE);
  beto = await person("Beto", "editor");
  caro = await person("Caro", "editor");
  dani = await person("Dani", "viewer");
  eva = await person("Eva", "admin");
  otra = await person("Olga", OWNER_ROLE, otherWorkspaceId);
  const connect = async (name: string, space = workspaceId, owner = ana) =>
    (
      await createConnection(roomy(deps), owner, {
        workspaceId: space,
        name,
        connectorId: "memory-sql",
        config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
  plain = await connect("Tienda");
  protectedConnection = await connect("Tienda protegida");
  otherConnection = await connect("Tienda de otro espacio", otherWorkspaceId, otra);
});

type NewRun = Partial<typeof queryRun.$inferInsert>;

/** A history row set by hand, to control the time and the error. */
async function insertRun(extra: NewRun = {}): Promise<string> {
  const id = extra.id ?? uuidv7();
  const failed = extra.status === "failed";
  await db.insert(queryRun).values({
    id,
    workspaceId,
    userId: beto.userId,
    origin: "editor",
    connectionId: plain,
    status: "succeeded",
    durationMs: 12,
    rowCount: 3,
    ...(failed ? { errorCode: "source_error", errorClass: "syntax" } : {}),
    ...extra,
  });
  return id;
}

const list = (actor: Actor, filter: RunHistoryFilter = {}, space = workspaceId) =>
  listQueryRuns({ db }, actor, space, filter);
const ids = (page: RunHistoryDto) => page.runs.map((run) => run.id);

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return error;
  }
  throw new Error("expected an error");
}

describe("quién ve qué", () => {
  it("quien ve la auditoría ve las de todas las personas; quien edita, solo las suyas", async () => {
    const mine = await insertRun({ userId: beto.userId });
    const hers = await insertRun({ userId: caro.userId });
    const unknown = await insertRun({ userId: null });

    const owner = await list(ana);
    expect(owner.scope).toBe("all");
    expect(new Set(ids(owner))).toEqual(new Set([mine, hers, unknown]));
    expect(new Set(ids(await list(eva)))).toEqual(new Set([mine, hers, unknown]));

    const own = await list(beto);
    expect(own.scope).toBe("own");
    expect(ids(own)).toEqual([mine]);
    expect(own.runs[0]?.user).toEqual({ id: beto.userId, name: "Beto" });
  });

  it("la persona que filtra por otra sin permiso recibe un rechazo, no una lista vacía", async () => {
    await insertRun({ userId: caro.userId });
    const error = await failure(list(beto, { userId: caro.userId }));
    expect(error).toMatchObject({ code: "forbidden", details: { reason: "history_other_people" } });
    // Asking for their own is the same as not filtering.
    expect(ids(await list(beto, { userId: beto.userId }))).toEqual([]);
    const own = await insertRun({ userId: beto.userId });
    expect(ids(await list(beto, { userId: beto.userId }))).toEqual([own]);
  });

  it("quien no edita consultas ni ve la auditoría no ve nada", async () => {
    await insertRun({ userId: dani.userId });
    expect(await failure(list(dani))).toMatchObject({ code: "forbidden" });
  });

  it("filtrar por una persona, quien ve todo, trae solo esa", async () => {
    const mine = await insertRun({ userId: beto.userId });
    await insertRun({ userId: caro.userId });
    expect(ids(await list(ana, { userId: beto.userId }))).toEqual([mine]);
  });

  it("lo de otro espacio no se ve, ni con su conexión ni con su espacio", async () => {
    await insertRun();
    const foreign = await insertRun({
      workspaceId: otherWorkspaceId,
      userId: otra.userId,
      connectionId: otherConnection,
    });
    expect(ids(await list(ana))).not.toContain(foreign);
    expect(ids(await list(ana, { connectionId: otherConnection }))).toEqual([]);
    expect(ids(await list(ana, { userId: otra.userId }))).toEqual([]);
    // A person of one workspace does not ask for the history of another.
    expect(await failure(list(ana, {}, otherWorkspaceId))).toMatchObject({ code: "forbidden" });
    expect(ids(await list(otra, {}, otherWorkspaceId))).toEqual([foreign]);
  });

  it("una ejecución cuyo dataset o conexión se borraron se conserva, sin ellos", async () => {
    const orphan = await insertRun({ connectionId: null, datasetId: null, datasetVersion: 2 });
    const [row] = (await list(beto)).runs;
    expect(row).toMatchObject({
      id: orphan,
      connectionId: null,
      datasetId: null,
      datasetVersion: 2,
    });
  });
});

describe("filtros", () => {
  it("por dataset, conexión, estado, origen y fechas", async () => {
    const created = await createDataset({ db }, ana, {
      workspaceId,
      connectionId: plain,
      name: "Clientes",
      query: 'select * from "tienda"."clientes"',
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    const day = (n: number) => new Date(Date.UTC(2026, 10, n, 12));
    const a = await insertRun({ datasetId: created.id, datasetVersion: 1, createdAt: day(10) });
    const b = await insertRun({
      status: "failed",
      origin: "agent",
      connectionId: protectedConnection,
      createdAt: day(11),
    });
    const c = await insertRun({ status: "cancelled", origin: "page", createdAt: day(12) });

    expect(ids(await list(ana, { datasetId: created.id }))).toEqual([a]);
    expect(ids(await list(ana, { connectionId: protectedConnection }))).toEqual([b]);
    expect(ids(await list(ana, { status: "failed" }))).toEqual([b]);
    expect(ids(await list(ana, { status: "cancelled" }))).toEqual([c]);
    expect(ids(await list(ana, { origin: "agent" }))).toEqual([b]);
    expect(ids(await list(ana, { origin: "page", status: "cancelled" }))).toEqual([c]);
    expect(ids(await list(ana, { origin: "page", status: "failed" }))).toEqual([]);
    // From includes the instant; until excludes it.
    expect(ids(await list(ana, { from: day(11) }))).toEqual([c, b]);
    expect(ids(await list(ana, { to: day(11) }))).toEqual([a]);
    expect(ids(await list(ana, { from: day(10), to: day(12) }))).toEqual([b, a]);
    expect(ids(await list(ana, { from: day(13) }))).toEqual([]);
  });

  it("la ruta rechaza lo que no entiende: un filtro mal escrito no se ignora", () => {
    const ok = runHistoryQuery.safeParse({
      datasetId: uuidv7(),
      status: "failed",
      from: "2026-11-10T00:00:00Z",
      to: "2026-11-11T00:00:00-03:00",
      limit: "50",
    });
    expect(ok.success).toBe(true);
    const bad = (value: Record<string, string>) => runHistoryQuery.safeParse(value).success;
    expect(bad({ datasetid: uuidv7() })).toBe(false);
    expect(bad({ datasetId: "no-es-uuid" })).toBe(false);
    expect(bad({ status: "roto" })).toBe(false);
    expect(bad({ origin: "otro" })).toBe(false);
    // Without a zone it is not known which instant it is.
    expect(bad({ from: "2026-11-10T00:00:00" })).toBe(false);
    expect(bad({ from: "ayer" })).toBe(false);
    expect(bad({ from: "2026-11-12T00:00:00Z", to: "2026-11-11T00:00:00Z" })).toBe(false);
    expect(bad({ from: "2026-11-12T00:00:00Z", to: "2026-11-12T00:00:00Z" })).toBe(false);
    expect(bad({ limit: "0" })).toBe(false);
    expect(bad({ limit: String(RUN_HISTORY_MAX_PAGE + 1) })).toBe(false);
    expect(bad({ limit: "1.5" })).toBe(false);
  });
});

describe("páginas", () => {
  /** Makes a row have the exact time, with microseconds a `Date` does not keep. */
  const at = (id: string, instant: string) =>
    db.execute(
      sql`update query_run set created_at = ${instant}::timestamptz where id = ${id}::uuid`,
    );

  it("recorre todo sin perder ni repetir, también con filas de la misma hora y microsegundos", async () => {
    // Three with the same time, two microseconds apart and three more separated.
    const instants = [
      "2026-11-10T10:00:00.000000Z",
      "2026-11-10T10:00:00.000000Z",
      "2026-11-10T10:00:00.000000Z",
      "2026-11-10T10:00:00.123400Z",
      "2026-11-10T10:00:00.123456Z",
      "2026-11-10T10:00:01.000000Z",
      "2026-11-10T10:00:02.000001Z",
      "2026-11-10T10:00:02.000002Z",
    ];
    const made: string[] = [];
    for (const instant of instants) {
      const id = await insertRun({ userId: beto.userId });
      await at(id, instant);
      made.push(id);
    }
    const d = made[3] ?? "";
    const e = made[4] ?? "";

    const expected = (
      await db.execute<{ id: string }>(
        sql`select id from query_run where workspace_id = ${workspaceId}::uuid order by created_at desc, id desc`,
      )
    ).rows.map((row) => row.id);
    expect(expected).toHaveLength(8);
    // A row at .123400 is not left out after one at .123456.
    expect(expected.indexOf(e)).toBeLessThan(expected.indexOf(d));

    for (const size of [1, 2, 3, 5, 8, 20]) {
      const seen: string[] = [];
      let after: RunHistoryFilter["after"];
      for (let guard = 0; guard < 20; guard += 1) {
        const page = await list(ana, { limit: size, ...(after ? { after } : {}) });
        expect(page.runs.length).toBeLessThanOrEqual(size);
        seen.push(...ids(page));
        if (page.next === null) break;
        after = readRunCursor(page.next);
      }
      expect(seen).toEqual(expected);
    }
  });

  it("la última página no trae siguiente, y la respuesta cumple su esquema", async () => {
    await insertRun();
    await insertRun();
    const first = await list(ana, { limit: 1 });
    expect(first.next).not.toBeNull();
    const last = await list(ana, { limit: 2 });
    expect(last.next).toBeNull();
    expect(runHistoryDto.parse(last)).toEqual(last);
    // Without a requested cap, the page is the usual one.
    expect((await list(ana)).runs).toHaveLength(2);
  });

  it("un cursor mal formado, cortado, viejo o inventado es un error de validación", () => {
    for (const text of [
      "x",
      uuidv7(),
      `2026-11-10T10:00:00Z_${uuidv7()}`,
      `2026-02-30T10:00:00.000000Z_${uuidv7()}`,
      "2026-11-10T10:00:00.000000Z_no-es-uuid",
      "'; drop table query_run; --",
    ]) {
      try {
        readRunCursor(text);
        throw new Error("expected an error");
      } catch (error) {
        expect(isAppError(error) && error.details.reason).toBe("invalid_cursor");
      }
    }
    expect(readRunCursor(`2026-11-10T10:00:00.123456Z_${uuidv7()}`).at).toBe(
      "2026-11-10T10:00:00.123456Z",
    );
  });
});

describe("el campo error", () => {
  const SOURCE_MESSAGE = 'relation "tienda.no_existe" does not exist';

  it("quien corrió la consulta ve el mensaje de la fuente; los demás, no", async () => {
    const error = await failure(
      runQuery(deps, beto, workspaceId, {
        target: {
          kind: "ad_hoc",
          connectionId: plain,
          text: 'select * from "tienda"."no_existe"',
          parameters: [],
        },
        params: {},
        origin: "editor",
      }),
    );
    expect(error.code).toBe("source_error");

    const own = (await list(beto)).runs[0];
    expect(own?.status).toBe("failed");
    expect(own?.error).toMatchObject({
      code: "source_error",
      errorClass: "syntax",
      sourceMessage: "relation tienda.no_existe does not exist",
      sourceMessageTruncated: false,
    });
    // Whoever sees the audit sees the code, the class and the fixed message, but not the original.
    const audited = (await list(ana)).runs[0];
    expect(audited?.error).toMatchObject({ code: "source_error", errorClass: "syntax" });
    expect(audited?.error?.sourceMessage).toBeNull();
    expect(audited?.error?.message).not.toContain("no_existe");
    expect(JSON.stringify(await list(ana))).not.toContain("no_existe");
  });

  it("un valor que la fuente repite en su mensaje no llega a otra persona", async () => {
    const hers = await insertRun({
      userId: caro.userId,
      status: "failed",
      error: {
        errorClass: "syntax",
        message: "The source rejected the query",
        sourceMessage: "invalid input syntax for type integer: norte-secreto",
      },
    });
    const seenByOwner = await list(ana);
    expect(JSON.stringify(seenByOwner)).not.toContain("norte-secreto");
    // Nor another person who edits: they only see their own.
    expect(ids(await list(beto))).not.toContain(hers);
    // Whoever ran it does see it: the run response showed it to them.
    expect((await list(caro)).runs[0]?.error?.sourceMessage).toContain("norte-secreto");
  });

  it("se recorta, y no sale con credenciales escritas dentro", async () => {
    await insertRun({
      status: "failed",
      error: {
        errorClass: "unavailable",
        message: "The source is not available",
        sourceMessage: `connect failed: postgres://lectora:clave-de-prueba-9@fuente.ejemplo.test/db ${"x".repeat(5000)}`,
      },
    });
    const error = (await list(beto)).runs[0]?.error;
    expect(error?.sourceMessageTruncated).toBe(true);
    expect(Array.from(error?.sourceMessage ?? "").length).toBeLessThanOrEqual(
      RUN_ERROR_TEXT_MAX + 1,
    );
    expect(error?.sourceMessage).not.toContain("clave-de-prueba-9");
  });

  it("de lo guardado sale una lista cerrada de campos, nada de lo demás", async () => {
    await insertRun({
      status: "failed",
      errorCode: "validation_failed",
      errorClass: null,
      error: {
        reason: "access_policy_not_applicable",
        problem: "missing_columns",
        columns: ["costo", "documento"],
        secret: "valor-que-no-debe-salir",
        stack: "at x (/srv/app/secreto.js:1)",
      },
    });
    const page = await list(beto);
    const error = page.runs[0]?.error;
    expect(error).toEqual({
      code: "validation_failed",
      errorClass: null,
      reason: "access_policy_not_applicable",
      limit: null,
      message: null,
      sourceMessage: null,
      sourceMessageTruncated: false,
    });
    const text = JSON.stringify(page);
    for (const hidden of ["costo", "documento", "valor-que-no-debe-salir", "secreto.js"]) {
      expect(text).not.toContain(hidden);
    }
  });

  it("un motivo o una clase con forma rara no sale", () => {
    const row = (error: unknown, errorClass: string | null) =>
      ({
        errorCode: "source_error",
        errorClass,
        error,
        userId: null,
        connectionId: null,
      }) as unknown as typeof queryRun.$inferSelect;
    expect(
      publicRunError(
        row({ reason: "valor del usuario: norte", limit: "A B" }, "con espacio"),
        true,
      ),
    ).toMatchObject({ errorClass: null, reason: null, limit: null });
    expect(publicRunError(row("texto suelto", null), true)).toMatchObject({
      code: "source_error",
      message: null,
      sourceMessage: null,
    });
    expect(publicRunError(row(["a"], null), true)?.sourceMessage).toBeNull();
    expect(publicRunError({ ...row(null, null), errorCode: null }, true)).toBeNull();
    expect(
      publicRunError(row({ sourceMessage: SOURCE_MESSAGE }, "syntax"), false)?.sourceMessage,
    ).toBeNull();
  });

  describe("con una política de acceso de por medio", () => {
    beforeEach(async () => {
      const created = await createDataset({ db }, ana, {
        workspaceId,
        connectionId: protectedConnection,
        name: "Clientes protegidos",
        query: 'select * from "tienda"."clientes"',
        definition: { parameters: [], columns: [], references: [], summaryOf: null },
      });
      await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
      await setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId: created.id,
        rows: [],
        columns: [{ column: "compras", class: "sensitive" }],
      });
    });

    const withSource = (userId: string, connectionId: string | null) =>
      insertRun({
        userId,
        connectionId,
        status: "failed",
        error: {
          errorClass: "syntax",
          message: "The source rejected the query",
          sourceMessage: "no es un número: 42",
        },
      });

    it("quien no ve toda la conexión no lee el mensaje, ni el de su propia ejecución", async () => {
      await withSource(beto.userId, protectedConnection);
      expect((await list(beto)).runs[0]?.error?.sourceMessage).toBeNull();
      expect((await list(beto)).runs[0]?.error?.errorClass).toBe("syntax");
    });

    it("quien sí la ve entera lee el de las suyas; en otra conexión sin política, también", async () => {
      await withSource(ana.userId, protectedConnection);
      expect((await list(ana, { userId: ana.userId })).runs[0]?.error?.sourceMessage).toBe(
        "no es un número: 42",
      );
      await withSource(beto.userId, plain);
      const mine = (await list(beto)).runs.find((run) => run.connectionId === plain);
      expect(mine?.error?.sourceMessage).toBe("no es un número: 42");
    });

    it("una conexión que se está quitando no abre el mensaje a quien no la veía entera", async () => {
      await withSource(beto.userId, protectedConnection);
      await withSource(ana.userId, protectedConnection);
      // Removing a connection marks it first and deletes it afterwards (ADR 0056): meanwhile the
      // run still points to it.
      await db
        .update(connection)
        .set({ deletingAt: new Date() })
        .where(eq(connection.id, protectedConnection));
      const mine = (await list(beto)).runs[0];
      expect(mine?.connectionId).toBe(protectedConnection);
      expect(mine?.error?.sourceMessage).toBeNull();
      // For whoever saw it whole nothing changes: they keep reading that of their own.
      expect((await list(ana, { userId: ana.userId })).runs[0]?.error?.sourceMessage).toBe(
        "no es un número: 42",
      );
    });

    it("sin conexión (se borró) no se puede saber, y no se muestra", async () => {
      await withSource(beto.userId, null);
      expect((await list(beto)).runs[0]?.error?.sourceMessage).toBeNull();
    });
  });

  it("un intento de SQL libre rechazado queda en el historial con su motivo, sin texto ni valores", async () => {
    const created = await createDataset({ db }, ana, {
      workspaceId,
      connectionId: protectedConnection,
      name: "Con política",
      query: 'select * from "tienda"."clientes"',
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: created.id,
      rows: [],
      columns: [{ column: "compras", class: "sensitive" }],
    });
    const denied = await failure(
      runQuery(deps, beto, workspaceId, {
        target: {
          kind: "ad_hoc",
          connectionId: protectedConnection,
          text: 'select * from "tienda"."clientes" where "nombre" = \'Ana Rojas\'',
          parameters: [],
        },
        params: {},
        origin: "editor",
      }),
    );
    expect(denied.details.reason).toBe("data_access_restricted");
    const row = (await list(ana)).runs[0];
    expect(row?.status).toBe("failed");
    expect(row?.error).toMatchObject({ code: "forbidden", reason: "data_access_restricted" });
    expect(JSON.stringify(await list(ana))).not.toContain("Ana Rojas");
  });
});

describe("ningún secreto sale por el historial", () => {
  it("lo que el conector repite en sus errores no aparece en la lista, para nadie", async () => {
    const PASSWORD = `Cl@ve "rara" 'con' /barras\\ y +más&=?#`;
    const API_KEY = "llave-api-inventada-0a1b2c3d";
    const leaky = (
      await createConnection(roomy(deps), ana, {
        workspaceId,
        name: "Filtra",
        connectorId: "leaky",
        config: {
          host: "fuente.ejemplo.test",
          user: "lectora",
          password: PASSWORD,
          apiKey: API_KEY,
        },
      })
    ).id;
    for (const actor of [beto, caro]) {
      await failure(
        runQuery(deps, actor, workspaceId, {
          target: { kind: "ad_hoc", connectionId: leaky, text: "select 1", parameters: [] },
          params: {},
          origin: "editor",
        }),
      );
    }
    const pages = [await list(ana), await list(beto), await list(caro), await list(eva)];
    expect(pages.every((page) => page.runs.length > 0)).toBe(true);
    expect(leaksIn(pages, [PASSWORD, API_KEY])).toEqual([]);
    // And the saved row does not carry the value of the fingerprint field or the query text either.
    const stored = await db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId));
    expect(stored.length).toBeGreaterThan(0);
    for (const page of pages) {
      for (const run of page.runs) expect(Object.keys(run)).not.toContain("paramsHash");
    }
  });

  it("borrar la conexión no rompe la lista", async () => {
    await insertRun({ connectionId: plain });
    await db.delete(connection).where(eq(connection.id, plain));
    const [row] = (await list(beto)).runs;
    expect(row?.connectionId).toBeNull();
  });
});

describe("las cifras de lo que leyó la fuente, con una restricción de filas (revisión)", () => {
  const CUSTOMERS = 'select * from "tienda"."clientes"';
  let governed: string;
  let open: string;

  const publish = async (name: string) => {
    const created = await createDataset({ db }, ana, {
      workspaceId,
      connectionId: protectedConnection,
      name,
      query: CUSTOMERS,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
    return created.id;
  };

  /** A run that read a lot from the source and delivered whatever is said. */
  const ran = (userId: string, extra: NewRun = {}) =>
    insertRun({
      userId,
      connectionId: protectedConnection,
      datasetId: governed,
      datasetVersion: 1,
      rowCount: 2,
      resultBytes: 100,
      bytesRead: 486_000,
      ...extra,
    });
  const rowOf = async (actor: Actor, id: string, filter: RunHistoryFilter = {}) => {
    const row = (await list(actor, filter)).runs.find((run) => run.id === id);
    if (!row) throw new Error("the run is not listed");
    return row;
  };
  const all = { rowCount: 2, resultBytes: 100, bytesRead: 486_000, sizesWithheld: false };

  beforeEach(async () => {
    governed = await publish("Clientes por región");
    open = await publish("Clientes sin política");
    const regionId = (
      await createUserAttribute({ db }, ana, { workspaceId, key: "region", type: "text" })
    ).id;
    const grant = (actor: Actor, values: readonly string[] | "all") =>
      setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId: regionId,
        subject: { userId: actor.userId },
        grant: values === "all" ? { all: true } : { all: false, values },
      });
    // Ana sees all rows; Beto, those of the north; Eva, who sees the audit, those of the south;
    // Caro was given no value: receives no row.
    await grant(ana, "all");
    await grant(beto, ["norte"]);
    await grant(eva, ["sur"]);
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: governed,
      rows: [{ column: "region", attributeId: regionId }],
      columns: [],
    });
  });

  it("quien no recibe todas las filas no lee cuánto leyó la fuente, ni en su propia ejecución", async () => {
    const mine = await ran(beto.userId);
    // What he himself received he does see: they are his rows.
    expect(await rowOf(beto, mine)).toMatchObject({
      rowCount: 2,
      resultBytes: 100,
      bytesRead: null,
      sizesWithheld: true,
    });
    // Whoever receives no row is not told either.
    const none = await ran(caro.userId, { rowCount: 0, resultBytes: 20 });
    expect(await rowOf(caro, none)).toMatchObject({
      rowCount: 0,
      bytesRead: null,
      sizesWithheld: true,
    });
    // Whoever sees all rows reads the figures of both.
    expect(await rowOf(ana, mine)).toMatchObject(all);
    expect(await rowOf(ana, none)).toMatchObject({ bytesRead: 486_000, sizesWithheld: false });
  });

  it("de la ejecución de otra persona tampoco se le dice cuántas filas recibió ni cuánto pesó", async () => {
    const hers = await ran(ana.userId, {
      rowCount: 1000,
      resultBytes: 90_000,
      truncatedBy: "rows",
    });
    // Eva sees everyone's runs, but only the rows of the south.
    expect((await list(eva)).scope).toBe("all");
    const seen = await rowOf(eva, hers);
    expect(seen).toMatchObject({
      rowCount: null,
      resultBytes: null,
      truncatedBy: null,
      bytesRead: null,
      sizesWithheld: true,
    });
    // The rest of the row is still there: who, when, which dataset and how it ended.
    expect(seen).toMatchObject({
      status: "succeeded",
      datasetId: governed,
      user: { id: ana.userId, name: "Ana" },
      durationMs: 12,
    });
    expect(JSON.stringify(seen)).not.toContain("486000");
    expect(JSON.stringify(seen)).not.toContain("90000");
    // And Ana, of her own, reads everything.
    expect(await rowOf(ana, hers)).toMatchObject({ rowCount: 1000, bytesRead: 486_000 });
  });

  it("un dataset sin política no restringe a nadie: sus cifras salen como siempre", async () => {
    const mine = await ran(beto.userId, { datasetId: open });
    expect(await rowOf(beto, mine)).toMatchObject(all);
  });

  it("sin dataset decide la conexión, y sin conexión no se puede saber", async () => {
    // A loose query on the connection with policies: Beto does not see it whole.
    const loose = await ran(beto.userId, { datasetId: null, datasetVersion: null });
    expect(await rowOf(beto, loose)).toMatchObject({ bytesRead: null, sizesWithheld: true });
    expect(await rowOf(ana, loose)).toMatchObject(all);
    // On a connection without policies there is nothing to hide.
    const free = await ran(beto.userId, {
      datasetId: null,
      datasetVersion: null,
      connectionId: plain,
    });
    expect(await rowOf(beto, free)).toMatchObject(all);
    // Without dataset or connection (they were deleted) it is not known what they protected: it is
    // not delivered.
    const orphan = await ran(beto.userId, {
      datasetId: null,
      datasetVersion: null,
      connectionId: null,
    });
    expect(await rowOf(beto, orphan)).toMatchObject({ bytesRead: null, sizesWithheld: true });
    expect(await rowOf(ana, orphan)).toMatchObject({
      rowCount: null,
      bytesRead: null,
      sizesWithheld: true,
    });
  });

  it("se decide al leer: sin la política, las mismas filas vuelven a traer sus cifras", async () => {
    const mine = await ran(beto.userId);
    expect((await rowOf(beto, mine)).bytesRead).toBeNull();
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: governed,
      rows: [],
      columns: [],
    });
    expect(await rowOf(beto, mine)).toMatchObject(all);
  });

  it("una fila sin cifras que ocultar no dice que ocultó algo", async () => {
    const failed = await ran(beto.userId, {
      status: "failed",
      rowCount: null,
      resultBytes: null,
      bytesRead: null,
    });
    expect(await rowOf(beto, failed)).toMatchObject({ bytesRead: null, sizesWithheld: false });
  });

  it("de punta a punta: lo que leyó la fuente al ejecutar no vuelve por el historial", async () => {
    const ranNow = await runQuery(deps, beto, workspaceId, {
      target: { kind: "dataset", datasetId: governed, source: "published" },
      params: {},
      origin: "editor",
    });
    const [stored] = await db.select().from(queryRun).where(eq(queryRun.id, ranNow.runId));
    // The source reported what it read, and it is from before the filter: it was saved.
    expect(stored?.bytesRead).toBeGreaterThan(0);
    expect(await rowOf(beto, ranNow.runId)).toMatchObject({
      rowCount: ranNow.rows.length,
      bytesRead: null,
      sizesWithheld: true,
    });
    expect(await rowOf(ana, ranNow.runId)).toMatchObject({
      bytesRead: stored?.bytesRead,
      sizesWithheld: false,
    });
  });
});
