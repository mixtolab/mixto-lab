/**
 * Bringing a table and joining it without writing SQL (ADR 0391), against a real Postgres: what
 * there is to bring, its rows before anything is saved, with which table it joins by how many rows
 * are found, and the figure that comes out of the model it leaves. The data are made up.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPostgresConnector, POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { createReaderAccount, type ReaderAccount } from "@mixto/connector-postgres/testing";
import { createConnectorRegistry } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import {
  type Actor,
  createLogger,
  createSecretBox,
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { serializeDataModel } from "@mixto/core/data-model";
import { type Database, dataset, queryRun } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { createDiskFileStore, createPostgresCache, createResultCache } from "@mixto/platform";
import { count, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { JoinInput, JoinProposal, JoinProposals } from "@/lib/bring/api";
import { barsIn, sketchOf } from "@/lib/dataset-table/column-sketch";
import { lookAt, rowsLooked } from "@/lib/dataset-table/looking";
import { type BringDeps, type BringRequest, bringTable, seeTable } from "./bring";
import { refreshCatalog } from "./catalog";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { openDataModelDraft, publishedDataModel, saveDataModelDraft } from "./data-models";
import { type JoinQuestion, joinProposals } from "./joins";
import { countLooked, keepRows } from "./looks";
import { askDataModel } from "./model-query";
import { fingerprintKey, type QueryRunRequest, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { listSourceTables } from "./source-tables";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

const COMPILED = await compiledWorker(SHAPE_WORKER);
const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: COMPILED,
});
const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

let t: TestDatabase;
let reader: ReaderAccount;
let db: Database;
let dir: string;
let workspaceId: string;
let connectionId: string;
/** Sees everything. */
let ana: Actor;
/** Makes datasets, and of some tables only sees a part. */
let beto: Actor;
/** Only sees pages. */
let dario: Actor;

interface Changes {
  readonly maxRows?: number;
  readonly timeoutMs?: number;
  /** The source charges for each reading. */
  readonly billed?: boolean;
}

function makeDeps({ maxRows = 1000, timeoutMs = 30_000, billed = false }: Changes = {}): BringDeps {
  const postgres = createPostgresConnector();
  const registry = createConnectorRegistry();
  registry.register(
    billed
      ? {
          ...postgres,
          manifest: {
            ...postgres.manifest,
            capabilities: [...postgres.manifest.capabilities, "async_jobs"],
          },
        }
      : postgres,
  );
  const logger = createLogger({ level: "error", sink: () => undefined });
  const dialectOf = (id: string | null) =>
    id === POSTGRES_MANIFEST.id && postgres.manifest.family === "sql"
      ? postgres.manifest.dialect
      : null;
  const cache = createPostgresCache(db);
  const maxAgeMs = 24 * 3_600_000;
  return {
    datasets: { db, registry },
    models: { db, dialectOf },
    sources: { db, registry, dialectOf },
    runs: {
      db,
      box,
      registry,
      network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
      logger,
      limits: { maxRows, timeoutMs, maxResultBytes: 1024 ** 2, maxBytesRead: 10 ** 9 },
      concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 5000 },
      fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
      queryCache: {
        results: createResultCache({
          cache,
          files: createDiskFileStore(dir),
          inlineMaxBytes: 256 * 1024,
          maxAgeMs,
          pollMs: { min: 10, max: 50 },
        }),
        cache,
        installation: { kind: "none" },
        maxAgeMs,
        now: () => new Date(),
      },
    },
    logger,
    runner,
  };
}

const from = (name: string, connection = connectionId) => ({
  connectionId: connection,
  path: ["prueba", name],
});
const bring = (name: string, more: Partial<BringRequest> = {}, actor = ana) =>
  bringTable(makeDeps(), actor, { workspaceId, table: from(name), ...more });
const propose = (
  table: JoinQuestion["table"],
  { billed, maxRows, timeoutMs, ...more }: Partial<JoinQuestion> & Changes = {},
): Promise<JoinProposals> =>
  joinProposals(
    makeDeps({
      ...(billed ? { billed } : {}),
      ...(maxRows ? { maxRows } : {}),
      ...(timeoutMs ? { timeoutMs } : {}),
    }),
    ana,
    {
      workspaceId,
      table,
      asked: false,
      ...more,
    },
  );
const bestOf = ({ proposals, best }: JoinProposals): JoinProposal => {
  const found = best === null ? undefined : proposals[best];
  if (found === undefined) throw new Error("No se propuso ninguna");
  return found;
};
const said = ({ datasetId, own, other, one, into }: JoinProposal): JoinInput => {
  if (one === null) throw new Error("No se puede unir");
  return {
    datasetId,
    own: own.name,
    other: other.name,
    one,
    into: into.kind === "model" ? { id: into.id } : { name: "Mediciones y estaciones" },
    dateLabel: "Fecha",
  };
};

const reasonOf = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error.details.reason ?? error.code;
    throw error;
  }
  return "no error";
};

const datasets = async (): Promise<number> => {
  const [row] = await db
    .select({ all: count() })
    .from(dataset)
    .where(eq(dataset.workspaceId, workspaceId));
  return row?.all ?? 0;
};
const readings = async (): Promise<number> => {
  const [row] = await db
    .select({ all: count() })
    .from(queryRun)
    .where(eq(queryRun.workspaceId, workspaceId));
  return row?.all ?? 0;
};

beforeAll(async () => {
  t = await createTestDatabase();
  reader = await createReaderAccount(t.url);
  db = t.db;
  dir = await mkdtemp(join(tmpdir(), "mixto-trae-"));
  await db.$client.query(`
    create schema prueba;
    create table prueba.estaciones (id int, nombre text, zona text);
    insert into prueba.estaciones values
      (1, 'Cerro', 'norte'), (2, 'Puerto', 'sur'), (3, 'Valle', 'norte'), (4, 'Bosque', 'sur');
    -- Códigos del 1 al 4, como los de las estaciones.
    create table prueba.cuidadores (id int, turno text);
    insert into prueba.cuidadores values (1, 'día'), (2, 'noche'), (3, 'día'), (4, 'noche');
    create table prueba.mediciones (dia date, estacion_id int, temperatura numeric(5,1));
    insert into prueba.mediciones
      select date '2026-01-01' + n / 4, case when n < 2 then 9 else n % 4 + 1 end, 10 + n % 4
      from generate_series(0, 479) n;
    create table prueba.avisos (codigo text, texto text);
    insert into prueba.avisos select 'A-' || n, 'aviso' from generate_series(1, 30) n;
    create table prueba.nada (estacion_id int, valor int);
    -- Una columna de cada tipo, con huecos y con textos que se parecen.
    create table prueba.entera as select
      n - 20 as entero, 120000000000000000 + n * 7 as enorme, (n * 1.37 - 9)::numeric(9,2) as exacto,
      n / 7.0::float8 as real, date '2025-11-20' + n * 3 as dia,
      timestamp '2026-03-28 21:40' + n * interval '37 minutes' as hora_local,
      timestamptz '2026-03-28 21:40Z' + n * interval '5 hours' as momento,
      time '00:10' + n * interval '13 minutes' as reloj, n % 3 = 0 as vale,
      (array['Ana', 'ana', 'ANA', 'Aná', 'd''Or', 'a\\b', '100%', 'a b ', null])[n % 9 + 1] as nombre
      from generate_series(1, 100) n
      union all select null, null, null, null, null, null, null, null, null, null;
    create table prueba.visitas (estacion_id int, personas int);
    insert into prueba.visitas select n % 4 + 1, n % 7 from generate_series(1, 40) n;
  `);
}, 120_000);

afterAll(async () => {
  await runner.close();
  await t?.drop();
  await reader?.drop();
  await rm(dir, { recursive: true, force: true });
});

const connect = async (name: string): Promise<string> => {
  const url = new URL(t.url);
  const { id } = await createConnection(roomy(makeDeps().runs), ana, {
    workspaceId,
    name,
    connectorId: POSTGRES_MANIFEST.id,
    config: {
      host: url.hostname,
      port: Number(url.port || 5432),
      database: url.pathname.slice(1),
      user: reader.user,
      password: reader.password,
      sslMode: "disable",
    },
  });
  await refreshCatalog(makeDeps().runs, ana, { workspaceId, connectionId: id });
  return id;
};

beforeEach(async () => {
  await db.execute(sql`truncate query_job, query_slot, cache_entry`);
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  dario = await person("dario", "viewer");
  connectionId = await connect("Red");
});

const list = (q = "", actor = ana) =>
  listSourceTables(makeDeps().sources, actor, { workspaceId, q });

/** Beto only sees the stations of the north. */
async function restrict(
  datasetId: string,
  columns: { column: string; class: "sensitive" | "hidden" }[] = [],
) {
  const zone = await createUserAttribute({ db }, ana, { workspaceId, key: "zona", type: "text" });
  const grant = (actor: Actor, value: { all: true } | { all: false; values: string[] }) =>
    setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: zone.id,
      subject: { userId: actor.userId },
      grant: value,
    });
  await grant(ana, { all: true });
  await grant(beto, { all: false, values: ["norte"] });
  await setDatasetAccess({ db }, ana, {
    workspaceId,
    datasetId,
    rows: [{ column: "zona", attributeId: zone.id }],
    columns,
  });
}

describe("what there is to bring", () => {
  it("lists the tables of each source, and says which one is already here", async () => {
    const { datasetId } = await bring("estaciones");
    const [source] = (await list()).sources;
    expect(source).toMatchObject({ id: connectionId, name: "Red", state: "ready", family: "sql" });
    const own = source?.tables.filter(({ path }) => path[0] === "prueba") ?? [];
    expect(own.map(({ name }) => name)).toContain("mediciones");
    expect(own.find(({ name }) => name === "estaciones")?.datasetId).toBe(datasetId);
    expect(own.find(({ name }) => name === "mediciones")?.datasetId).toBeNull();
  });

  it("finds one by what is written", async () => {
    const [source] = (await list("prueba cuid")).sources;
    expect(source?.tables.map(({ name }) => name)).toEqual(["cuidadores"]);
    expect(source?.total).toBe(1);
  });

  it("does not name the tables to whoever does not see the whole source", async () => {
    await restrict((await bring("estaciones")).datasetId);
    const [source] = (await list("", beto)).sources;
    expect(source).toMatchObject({ state: "partial", tables: [], total: 0 });
    expect(await reasonOf(bring("visitas", {}, beto))).toBe("data_access_restricted");
    expect(await reasonOf(list("", dario))).toBe("missing_permission");
  });
});

describe("seeing it before bringing it", () => {
  const see = (name: string, changes: Changes & { asked?: boolean } = {}) =>
    seeTable(makeDeps(changes), ana, {
      workspaceId,
      table: from(name),
      asked: changes.asked ?? false,
    });

  it("shows its rows and saves nothing", async () => {
    const seen = await see("estaciones");
    expect(seen).toMatchObject({
      name: "Estaciones",
      more: false,
      count: 4,
      columns: [
        { name: "id", type: "integer" },
        { name: "nombre", type: "text" },
        { name: "zona", type: "text" },
      ],
    });
    expect(seen.rows?.[0]).toEqual([1, "Cerro", "norte"]);
    expect(await datasets()).toBe(0);
  });

  it("says there are more when they are not all of them", async () => {
    const seen = await see("mediciones", { maxRows: 50 });
    expect(seen.rows).toHaveLength(50);
    expect(seen.more).toBe(true);
  });

  it("does not read a source that charges until it is asked for", async () => {
    const seen = await see("estaciones", { billed: true });
    expect(seen.rows).toBeNull();
    expect(seen.columns.map(({ name }) => name)).toEqual(["id", "nombre", "zona"]);
    expect(await readings()).toBe(0);
  });

  it("shows one that is already here, to join it", async () => {
    const { datasetId } = await bring("estaciones");
    const seen = await seeTable(makeDeps(), ana, {
      workspaceId,
      table: { datasetId },
      asked: false,
    });
    expect(seen).toMatchObject({ name: "Estaciones", count: 4, more: false });
  });

  it("says that a table is not there", async () => {
    expect(await reasonOf(see("otra"))).toBe("no_such_resource");
  });
});

describe("with which one it joins", () => {
  it("is said by the rows that are found, and not by the same name", async () => {
    await bring("estaciones");
    const found = await propose(from("mediciones"));
    expect(bestOf(found)).toMatchObject({
      name: "Estaciones",
      own: { name: "estacion_id" },
      other: { name: "id" },
      one: "other",
      reviewed: 480,
      matched: 478,
      whole: true,
      into: { kind: "new" },
      copies: [],
    });
    // Nothing was brought by asking.
    expect(await datasets()).toBe(1);
  });

  it("is the same the other way round", async () => {
    await bring("mediciones");
    expect(bestOf(await propose(from("estaciones")))).toMatchObject({
      own: { name: "id" },
      other: { name: "estacion_id" },
      one: "own",
      matched: 478,
    });
  });

  it("with codes that are found the same in two tables, the name settles it", async () => {
    await bring("cuidadores");
    await bring("estaciones");
    const found = await propose(from("mediciones"));
    expect(found.proposals.map(({ name }) => name)).toContain("Cuidadores");
    expect(bestOf(found).name).toBe("Estaciones");
  });

  it("does not offer one where the code is repeated, and says why if somebody chooses it", async () => {
    const { datasetId } = await bring("visitas");
    expect((await propose(from("mediciones"))).proposals).toEqual([]);
    const chosen = await propose(from("mediciones"), {
      only: { datasetId, columns: { own: "estacion_id", other: "estacion_id" } },
    });
    expect(chosen.proposals).toMatchObject([{ one: null, matched: 478 }]);
  });

  it("looks only at the tables it is asked for, even if another model already joins them", async () => {
    const { datasetId: stations } = await bring("estaciones");
    const { datasetId: keepers } = await bring("cuidadores");
    const { datasetId } = await bring("mediciones", {
      join: said(bestOf(await propose(from("mediciones")))),
    });
    // Nothing is left to join it with, but another model can be drawn with the same two.
    const names = async (more: Partial<JoinQuestion>) =>
      (await propose({ datasetId }, more)).proposals.map(({ name }) => name);
    expect(await names({})).not.toContain("Estaciones");
    expect(await names({ among: [stations] })).toEqual(["Estaciones"]);
    expect(await names({ among: [keepers] })).not.toContain("Estaciones");
    expect(await names({ among: [] })).toEqual([]);
  });

  it("offers nothing with an empty table, or with one that has nothing in common", async () => {
    await bring("nada");
    await bring("avisos");
    const found = await propose(from("estaciones"));
    expect(found).toMatchObject({ proposals: [], best: null, costs: false });
    expect(found.others.map(({ name }) => name)).toEqual(["Avisos", "Nada"]);
  });

  it("counts a table that does not fit in one reading", async () => {
    await bring("estaciones");
    expect(bestOf(await propose(from("mediciones"), { maxRows: 100 }))).toMatchObject({
      reviewed: 480,
      matched: 478,
    });
  });

  it("says that one does not fit in a reading, and compares it when asked", async () => {
    // Nothing in the names of these two says that they go together: only their rows do.
    await bring("cuidadores");
    const question = { maxRows: 30 };
    const left = await propose(from("visitas"), question);
    expect(left).toMatchObject({ proposals: [], best: null, costs: false, large: true });
    const asked = await propose(from("visitas"), { ...question, asked: true });
    expect(asked.large).toBe(false);
    expect(asked.proposals).toContainEqual(
      expect.objectContaining({ name: "Cuidadores", reviewed: 40, matched: 40 }),
    );
    expect(await propose(from("visitas"))).toMatchObject({ large: false });
  });

  it("says that some was not compared when the time ran out, and not that nothing was found", async () => {
    await bring("estaciones");
    const late = await propose(from("mediciones"), { timeoutMs: 1 });
    expect(late).toMatchObject({ proposals: [], best: null, costs: false, large: true });
    expect(bestOf(await propose(from("mediciones"), { asked: true })).fits).toBe(true);
  });

  it("counts once what is already here", async () => {
    await bring("estaciones");
    const { datasetId } = await bring("mediciones");
    const first = await propose({ datasetId });
    const before = await readings();
    expect(await propose({ datasetId })).toEqual(first);
    expect(await readings()).toBe(before);
  });

  it("does not read a source that charges until it is asked for", async () => {
    await bring("estaciones");
    const before = await readings();
    const found = await propose(from("mediciones"), { billed: true });
    expect(found).toMatchObject({ proposals: [], costs: true });
    expect(await readings()).toBe(before);
  });
});

describe("bringing it", () => {
  it("leaves it published, with what it has", async () => {
    const brought = await bring("mediciones");
    expect(brought).toMatchObject({ name: "Mediciones", model: null });
    // With the same name there is another one, and not a failure.
    expect((await bring("mediciones")).name).toBe("Mediciones (2)");
    // The one somebody wrote is not changed behind their back.
    expect(await reasonOf(bring("mediciones", { name: "Mediciones" }))).toBe("name_taken");
  });

  it("joins it in a new model that answers by the other table", async () => {
    await bring("estaciones");
    const join = said(bestOf(await propose(from("mediciones"))));
    const { model } = await bring("mediciones", { join });
    expect(model).toMatchObject({ name: "Mediciones y estaciones", made: true });
    const answer = await ask(model?.id ?? "", {
      columns: {
        _media: {
          kind: "measure",
          table: "mediciones",
          column: "temperatura",
          agg: "avg",
        },
        _estacion: { kind: "dimension", table: "estaciones", column: "nombre" },
      },
      measures: ["_media"],
      by: [{ dimension: "_estacion" }],
    });
    const { rows } = await db.$client.query(`
      select e.nombre, avg(m.temperatura) from prueba.mediciones m
      left join prueba.estaciones e on e.id = m.estacion_id group by 1`);
    const plain = (all: readonly (readonly unknown[])[]) =>
      all.map(([name, value]) => `${name} ${Number(value).toFixed(4)}`).sort();
    expect(plain(answer)).toEqual(plain(rows.map((row) => Object.values(row))));
  });

  it("puts a third one in the model that is there, and the draft keeps what it had", async () => {
    await bring("estaciones");
    const first = await bring("mediciones", {
      join: said(bestOf(await propose(from("mediciones")))),
    });
    const target = { workspaceId, modelId: first.model?.id ?? "" };
    const deps = makeDeps().models;
    const draft = await openDataModelDraft(deps, ana, target);
    await saveDataModelDraft(deps, ana, {
      ...target,
      document: serializeDataModel({
        ...draft.document,
        measures: {
          propia: {
            label: "Propia",
            table: "mediciones",
            value: { kind: "aggregate", agg: "count_rows" },
          },
        },
      }),
      expectedRevision: draft.revision,
    });
    const proposal = bestOf(await propose(from("visitas")));
    expect(proposal).toMatchObject({
      name: "Estaciones",
      into: { kind: "model", id: target.modelId },
    });
    const { model } = await bring("visitas", { join: said(proposal) });
    expect(model).toMatchObject({ id: target.modelId, made: false });
    const published = await publishedDataModel(db, target);
    expect(Object.keys(published?.model.tables ?? {}).sort()).toEqual([
      "estaciones",
      "mediciones",
      "visitas",
    ]);
    expect(published?.model.measures).toEqual({});
    const after = await openDataModelDraft(deps, ana, target);
    expect(Object.keys(after.document.tables)).toContain("visitas");
    expect(Object.keys(after.document.measures)).toEqual(["propia"]);
  });

  it("does not join twice, and if the join fails the table does not stay", async () => {
    await bring("estaciones");
    const join = said(bestOf(await propose(from("mediciones"))));
    const { datasetId, model } = await bring("mediciones", { join });
    const again = { ...join, into: { id: model?.id ?? "" } };
    expect(
      await reasonOf(
        bringTable(makeDeps(), ana, { workspaceId, table: { datasetId }, join: again }),
      ),
    ).toBe("already_joined");
    expect((await propose({ datasetId })).others).toMatchObject([{ joined: true }]);
    const before = await datasets();
    expect(await reasonOf(bring("visitas", { join: { ...join, own: "no_existe" } }))).toBe(
      "not_joinable",
    );
    expect(await datasets()).toBe(before);
  });

  it("asks for copies of two tables that come from different sources", async () => {
    const { datasetId } = await bring("estaciones");
    const other = await connect("Otra red");
    const proposal = bestOf(await propose(from("mediciones", other)));
    expect(proposal.copies).toEqual([
      { datasetId: null, name: "mediciones" },
      { datasetId, name: "Estaciones" },
    ]);
    const before = await datasets();
    expect(
      await reasonOf(
        bringTable(makeDeps(), ana, {
          workspaceId,
          table: from("mediciones", other),
          join: said(proposal),
        }),
      ),
    ).toBe("needs_saved_copy");
    expect(await datasets()).toBe(before);
  });
});

describe("whoever does not see all of a source", () => {
  const see = (table: JoinQuestion["table"], actor = ana) =>
    seeTable(makeDeps(), actor, { workspaceId, table, asked: false });
  const joins = (table: JoinQuestion["table"], actor = ana, more: Partial<JoinQuestion> = {}) =>
    joinProposals(makeDeps(), actor, { workspaceId, table, asked: false, ...more });

  // A model is made by whoever sees its sources whole (ADR 0246), so the two ends ask for the same.
  it("does not see rows, nor how many are found, also if they were counted before", async () => {
    const { datasetId } = await bring("estaciones");
    const readings = await bring("mediciones");
    expect((await see({ datasetId }, beto)).rows).toHaveLength(4);
    expect(bestOf(await joins({ datasetId }, beto)).matched).toBe(478);

    await restrict(datasetId);
    expect((await see({ datasetId })).rows).toHaveLength(4);
    expect(bestOf(await joins({ datasetId })).matched).toBe(478);
    for (const table of [{ datasetId }, { datasetId: readings.datasetId }]) {
      expect(await reasonOf(see(table, beto))).toBe("not_joinable");
      expect(await reasonOf(joins(table, beto))).toBe("not_joinable");
    }
    // The table as it is in its source would skip what the dataset protects.
    for (const name of ["estaciones", "visitas"]) {
      expect(await reasonOf(see(from(name), beto))).toBe("data_access_restricted");
      expect(await reasonOf(joins(from(name), beto))).toBe("data_access_restricted");
    }
    for (const table of [{ datasetId }, from("visitas")]) {
      expect(await reasonOf(see(table, dario))).toBe("missing_permission");
      expect(await reasonOf(joins(table, dario))).toBe("missing_permission");
    }
  });

  it("is not told of what is protected when joining one of another source", async () => {
    const { datasetId } = await bring("estaciones");
    await restrict(datasetId);
    const other = await connect("Otra red");
    const columns = { own: "estacion_id", other: "id" };
    const found = await joins(from("mediciones", other), beto, { only: { datasetId, columns } });
    expect(found).toMatchObject({ proposals: [], best: null, others: [] });
    const proposal = said(bestOf(await joins(from("mediciones", other))));
    const before = await datasets();
    const attempt = bringTable(makeDeps(), beto, {
      workspaceId,
      table: from("mediciones", other),
      join: proposal,
    });
    expect(await reasonOf(attempt)).toBe("not_joinable");
    expect(await datasets()).toBe(before);
  });

  it("does not see a column that is hidden from everyone", async () => {
    const { datasetId } = await bring("estaciones");
    await restrict(datasetId, [{ column: "nombre", class: "hidden" }]);
    const seen = await see({ datasetId });
    expect(seen.columns.map(({ name }) => name)).toEqual(["id", "zona"]);
    expect(JSON.stringify(seen)).not.toMatch(/Cerro|Puerto|Valle|Bosque/);
  });

  it("joins only with a table and in a model of its workspace", async () => {
    await bring("estaciones");
    const proposal = said(bestOf(await propose(from("mediciones"))));
    const made = await bring("mediciones", { join: proposal });
    const model = made.model?.id ?? "";
    const before = await datasets();
    const elsewhere = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const eva = (await insertUser(db, `eva-${uuidv7()}@ejemplo.test`)).id;
    const other = await addMember(db, elsewhere, eva, OWNER_ROLE);
    const attempt = (table: BringRequest["table"]) =>
      bringTable(makeDeps(), other, { workspaceId: elsewhere, table, join: proposal });
    expect(await reasonOf(attempt(from("visitas")))).toBe("no_such_resource");
    expect(await reasonOf(attempt({ datasetId: made.datasetId }))).toBe("not_joinable");
    // One that is not in the workspace is the same as one that is not anywhere.
    const nowhere = { ...proposal, into: { id: uuidv7() } };
    expect(await reasonOf(bring("visitas", { join: nowhere }))).toBe("not_found");
    const nobody = { ...proposal, datasetId: uuidv7(), into: { id: model } };
    expect(await reasonOf(bring("visitas", { join: nobody }))).toBe("not_joinable");
    expect(await datasets()).toBe(before);
  });
});

describe("looking only at some of its rows", () => {
  const north = { kind: "values", column: "zona", type: "text", values: ["norte"] } as const;
  const south = { ...north, values: ["sur"] };
  const second = {
    kind: "stretch",
    column: "estacion_id",
    type: "integer",
    from: 2,
    to: 3,
  } as const;
  const firstDays = {
    kind: "stretch",
    column: "dia",
    type: "date",
    from: "2026-01-01",
    to: "2026-01-03",
  } as const;
  const see = (name: string, looks: QueryRunRequest["looks"], maxRows?: number) =>
    seeTable(makeDeps(maxRows === undefined ? {} : { maxRows }), ana, {
      workspaceId,
      table: from(name),
      asked: true,
      looks,
    });
  /** What a person receives of a table that is here, and how many they are told there are. */
  const look = async (
    actor: Actor,
    datasetId: string,
    looks: NonNullable<QueryRunRequest["looks"]>,
    maxRows = 1000,
  ) => {
    const { runs } = makeDeps({ maxRows });
    const request: QueryRunRequest = {
      target: { kind: "dataset", datasetId, source: "published" },
      params: {},
      origin: "editor",
      looks,
    };
    const answer = await runQuery(runs, actor, workspaceId, request);
    const counted = await countLooked(runs, actor, workspaceId, request, answer);
    return { ...answer, counted };
  };

  it("finds them in all of it, and counts them when they do not fit", async () => {
    const cut = await see("mediciones", [second], 50);
    expect(cut).toMatchObject({ more: true, findable: true, count: 119 });
    expect(cut.rows?.every((row) => row[1] === 2)).toBe(true);
    const whole = await see("mediciones", [second], 200);
    expect([whole.rows?.length, whole.more, whole.count]).toEqual([119, false, 119]);
    const both = await see("mediciones", [second, firstDays]);
    expect(both.rows?.map(([, station]) => station)).toEqual([2]);
    expect((await see("mediciones", undefined, 50)).count).not.toBe(119);
  });

  /** Each column of `prueba.entera`: a case for each one, because each one is a dozen readings. */
  const KINDS = [
    "entero",
    "enorme",
    "exacto",
    "real",
    "dia",
    "hora_local",
    "momento",
    "reloj",
    "vale",
    "nombre",
  ];
  const ZONES = ["Etc/UTC", "America/Santiago"];

  describe("are the same ones on the screen, in the source and in the query", () => {
    const query = "select * from prueba.entera";
    const run = async (text: string) =>
      runQuery(makeDeps().runs, ana, workspaceId, {
        target: { kind: "ad_hoc", connectionId, text, parameters: [] },
        params: {},
        origin: "editor",
      });

    it("goes through every column of the table", async () => {
      const { columns, rows } = await run(query);
      expect(rows).toHaveLength(101);
      expect(columns.map(({ name }) => name)).toEqual(KINDS);
    });

    it.each(ZONES.flatMap((zone) => KINDS.map((name) => [name, zone] as const)))(
      "%s in %s",
      async (name, timeZone) => {
        const { runs, sources } = makeDeps();
        const { datasetId } = await bring("entera");
        const { columns, rows } = await run(query);
        const at = KINDS.indexOf(name);
        const column = columns[at];
        if (column === undefined) throw new Error(`No está ${name}`);
        const sketch = sketchOf(rows.length, (row) => rows[row]?.[at], column.type, { timeZone });
        const bars = sketch.kind === "range" ? sketch.bars.length : barsIn(sketch);
        expect(bars).toBeGreaterThan(1);
        for (const [first, last] of [
          [0, 0],
          [1, Math.min(3, bars - 1)],
          [bars - 1, bars - 1],
        ] as const) {
          const chosen = lookAt(at, column, sketch, [first, last]);
          if (chosen === null) throw new Error(`Nada que mirar en ${name}`);
          const seen = [...rowsLooked({ columns, rows }, [chosen])]
            .map((row) => JSON.stringify(rows[row]))
            .sort();
          const said = JSON.stringify(chosen.of);
          const found = await look(ana, datasetId, [chosen.of]);
          expect(found.rows.map((row) => JSON.stringify(row)).sort(), said).toEqual(seen);
          const text = await keepRows({ ...sources, ...runs }, ana, {
            workspaceId,
            datasetId,
            query,
            looks: [chosen.of],
          });
          if (text === null) throw new Error(`No se escribió ${said}`);
          const kept = (await run(text)).rows.map((row) => JSON.stringify(row)).sort();
          expect(kept, text).toEqual(seen);
        }
      },
    );
  });

  it("keeps the same rows once it is written in the query", async () => {
    const { datasetId } = await bring("mediciones");
    const deps = makeDeps();
    const query = 'select * from "prueba"."mediciones"';
    const text = await keepRows({ ...deps.sources, ...deps.runs }, ana, {
      workspaceId,
      datasetId,
      query,
      looks: [second, firstDays],
    });
    if (text === null) throw new Error("No se escribió");
    expect(text.startsWith(query)).toBe(true);
    const written = await runQuery(deps.runs, ana, workspaceId, {
      target: { kind: "ad_hoc", connectionId, text, parameters: [] },
      params: {},
      origin: "editor",
    });
    expect(written.rows).toEqual((await look(ana, datasetId, [second, firstDays])).rows);
    expect(written.rows).toHaveLength(1);
  });

  it("does not bring nor count what whoever looks does not see, also if it was found before", async () => {
    const { datasetId } = await bring("estaciones");
    await restrict(datasetId, [{ column: "nombre", class: "sensitive" }]);
    expect(await look(ana, datasetId, [south])).toMatchObject({ counted: 2 });
    expect(await look(ana, datasetId, [north], 1)).toMatchObject({ truncated: true, counted: 2 });

    const nothing = await look(beto, datasetId, [south]);
    expect([nothing.rows, nothing.counted]).toEqual([[], 0]);
    const all = { ...north, values: ["norte", "sur"] };
    const own = await look(beto, datasetId, [all], 1);
    expect([own.rows.length, own.truncated, own.counted]).toEqual([1, true, 2]);
    expect(JSON.stringify(own)).not.toMatch(/Cerro|Puerto|Valle|Bosque|sur/);
    // How many say a name would say who has it: a column that arrives empty is not asked about.
    const byName = { ...north, column: "nombre", values: ["Cerro"] };
    expect((await look(ana, datasetId, [byName])).counted).toBe(1);
    expect(await reasonOf(look(beto, datasetId, [byName]))).not.toBe("no error");
  });

  it("does not ask about a column that is hidden from everyone", async () => {
    const { datasetId } = await bring("estaciones");
    await restrict(datasetId, [{ column: "nombre", class: "hidden" }]);
    const byName = { ...north, column: "nombre", values: ["Cerro"] };
    expect(await reasonOf(look(ana, datasetId, [byName]))).not.toBe("no error");
  });
});

async function ask(modelId: string, question: Record<string, unknown>) {
  const { answer } = await askDataModel(makeDeps().runs, ana, workspaceId, {
    modelId,
    question,
    origin: "editor",
  });
  return answer.rows;
}
