/**
 * The route of the column classes (ADR 0273), with the real database: whoever administers access
 * marks a column as sensitive or hidden and unmarks it, and what changes is what whoever reads the
 * published version receives. Around it: what the record says before saving, that two changes at
 * once do not overwrite each other, that row policies are not touched, and who can enter.
 *
 * The sales, people and documents are made up.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createConnectorRegistry } from "@mixto/connectors";
import {
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
  SAMPLE_PORT,
} from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  isAppError,
  normalizeResultColumns,
  OWNER_ROLE,
  plainColumn,
  secretKeyringFrom,
  toPublicError,
  UNNAMED_COLUMN_PREFIX,
  uuidv7,
} from "@mixto/core";
import { type Database, listAudit } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { columnClassesInput, datasetAccessDto } from "@/lib/data-access-api";
import type { ApiContext } from "./api";
import { createConnection } from "./connections";
import {
  createUserAttribute,
  datasetAccessRevision,
  getDatasetAccess,
  hasFullConnectionAccess,
  listOpenDatasets,
  setAttributeGrant,
  setDatasetAccess,
} from "./data-access";
import {
  changeDatasetColumnClasses,
  datasetAccessSheet,
  OPEN_DATASETS_PAGE,
  openDatasetsPage,
} from "./data-access-api";
import { createDataset, openDraft, saveDraft, saveVersion } from "./datasets";
import { fingerprintKey, type QueryRunDeps, type QueryRunRequest, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

/** Sales of a made-up store. */
const COLUMNS = [
  { name: "id", type: "integer" as const },
  { name: "region", type: "text" as const },
  { name: "vendedora", type: "text" as const },
  { name: "monto", type: "decimal" as const },
  { name: "documento", type: "text" as const },
];
const SALES = {
  path: ["tienda", "ventas"],
  kind: "table" as const,
  columns: COLUMNS,
  rows: [
    [1, "norte", "Rosa Paz", "100.00", "DOC-1001"],
    [2, "sur", "Lola Mar", "200.50", "DOC-1002"],
    [3, "centro", "Inés Sol", "300.00", "DOC-1003"],
  ],
};
const SALES_SQL = 'select * from "tienda"."ventas"';
/**
 * A summary whose first column the source delivers without a name, like a count without an alias.
 */
const UNNAMED = {
  path: ["tienda", "resumen"],
  kind: "table" as const,
  columns: [
    { name: "", type: "integer" as const },
    { name: "region", type: "text" as const },
  ],
  rows: [
    [2, "norte"],
    [1, "sur"],
  ],
};
const NO_POLICY = datasetAccessRevision({ rows: [], columns: [] });

let t: TestDatabase;
let db: Database;
let deps: QueryRunDeps;
let workspaceId: string;
/** Owner: administers access and sees the sensitive data. */
let ana: Actor;
/** Editor: neither administers access nor sees the sensitive data. */
let beto: Actor;
/** Administrator: administers access just like Ana. */
let eva: Actor;
let shop: string;
let otherShop: string;
/** The dataset that is marked: published, with its columns saved. */
let sales: string;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

async function newDataset(
  name: string,
  connectionId: string,
  options: { publish?: boolean; columns?: typeof COLUMNS; folder?: string } = {},
): Promise<string> {
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId,
    name,
    ...(options.folder === undefined ? {} : { folder: options.folder }),
    query: SALES_SQL,
    definition: {
      parameters: [],
      columns: (options.columns ?? []).map(({ name, type }) =>
        // The amount column has a label, as if someone had set it in the editor.
        name === "monto"
          ? { ...plainColumn(name, type), label: "Monto vendido" }
          : plainColumn(name, type),
      ),
      references: [],
      summaryOf: null,
    },
  });
  if (options.publish !== false) {
    await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  }
  return created.id;
}

beforeEach(async () => {
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([createSampleSource({ tables: [SALES, UNNAMED] })]));
  deps = {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
    limits: {
      maxRows: 1000,
      timeoutMs: 10_000,
      maxResultBytes: 1024 * 1024,
      maxBytesRead: 10 ** 9,
    },
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  eva = await person("eva", "admin");

  const connect = async (name: string) =>
    (
      await createConnection(roomy(deps), ana, {
        workspaceId,
        name,
        connectorId: "memory-sql",
        config: {
          host: SAMPLE_HOST,
          port: SAMPLE_PORT,
          user: "lectora",
          password: SAMPLE_PASSWORD,
        },
      })
    ).id;
  shop = await connect("Tienda");
  otherShop = await connect("Otra tienda");
  sales = await newDataset("Ventas", shop, { columns: COLUMNS });
});

const ctxOf = (actor: Actor): ApiContext => ({ actor, workspaceId });
const sheet = (actor: Actor, datasetId = sales) =>
  datasetAccessSheet({ db }, ctxOf(actor), datasetId);
const change = (
  actor: Actor,
  expectedRevision: string,
  columns: { column: string; class: "normal" | "sensitive" | "hidden" }[],
  datasetId = sales,
  confirmation: { confirm?: string[]; version?: number | undefined } = {},
) =>
  changeDatasetColumnClasses({ db }, ctxOf(actor), datasetId, {
    expectedRevision,
    columns,
    ...confirmation,
  });

const published = (datasetId: string): QueryRunRequest => ({
  target: { kind: "dataset", datasetId, source: "published" },
  params: {},
  origin: "editor",
});
const run = (actor: Actor, datasetId = sales) =>
  runQuery(deps, actor, workspaceId, published(datasetId));

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return error;
  }
  throw new Error("expected an error");
}

const policyAudit = async () =>
  (await listAudit(db, { workspaceId, action: "data_access.policy_set" }, { limit: 200 })).rows;

describe("la ficha del acceso de un dataset", () => {
  it("sin política: dice las columnas publicadas, que la conexión está abierta y qué más hay abierto", async () => {
    const summary = await newDataset("Resumen de ventas", shop);
    await newDataset("Apuntes sin publicar", shop, { publish: false });
    await newDataset("Ventas de la otra", otherShop);

    const found = await sheet(ana);
    expect(found).toEqual({
      revision: NO_POLICY,
      columns: [],
      rowPolicies: 0,
      published: {
        number: 1,
        columns: COLUMNS.map((column) => ({
          ...column,
          label: column.name === "monto" ? "Monto vendido" : null,
        })),
      },
      connection: {
        id: shop,
        name: "Tienda",
        governed: false,
        // Neither the same dataset, nor the unpublished one, nor that of another connection.
        open: { total: 1, datasets: [{ id: summary, name: "Resumen de ventas" }], next: null },
      },
      viewer: { seesSensitive: true },
    });
    // The shape that comes out of the route is accepted by its schema: nothing more and nothing
    // less.
    expect(datasetAccessDto.parse(found)).toEqual(found);
  });

  it("no supone columnas: una versión publicada sin medir, y un dataset sin publicar", async () => {
    const unmeasured = await newDataset("Resumen de ventas", shop);
    const unpublished = await newDataset("Apuntes sin publicar", shop, { publish: false });
    expect((await sheet(ana, unmeasured)).published).toEqual({ number: 1, columns: null });
    expect((await sheet(ana, unpublished)).published).toBeNull();
  });

  it("no trae ningún valor de los datos", async () => {
    const text = JSON.stringify(await sheet(ana));
    expect(text).not.toMatch(/DOC-100\d|Rosa Paz|Lola Mar|Inés Sol/);
  });

  it("los datasets abiertos van por páginas, por nombre, y cada página dice el total y cómo seguir", async () => {
    await newDataset("zeta", shop);
    await newDataset("Beta", shop);
    await newDataset("alfa", shop);
    // Two with the same name in different folders: the order cannot skip or repeat one.
    const twinA = await newDataset("gamma", shop);
    const twinB = await newDataset("Gamma", shop, { folder: "Archivo" });
    const target = { workspaceId, datasetId: sales, limit: 2 };

    const first = await listOpenDatasets({ db }, ana, target);
    expect(first.total).toBe(5);
    expect(first.datasets.map((d) => d.name)).toEqual(["alfa", "Beta"]);
    if (first.next === null) throw new Error("expected a second page");
    const second = await listOpenDatasets({ db }, ana, { ...target, after: first.next });
    expect(second.total).toBe(5);
    expect(new Set(second.datasets.map((d) => d.id))).toEqual(new Set([twinA, twinB]));
    if (second.next === null) throw new Error("expected a third page");
    const third = await listOpenDatasets({ db }, ana, { ...target, after: second.next });
    expect(third.datasets.map((d) => d.name)).toEqual(["zeta"]);
    expect(third.next).toBeNull();

    // Through the route: the record brings the first page, and its `next` serves as is for the
    // next.
    const found = await sheet(ana);
    expect(found.connection?.open).toMatchObject({ total: 5, next: null });
    expect(found.connection?.open.datasets).toHaveLength(5);
    expect(OPEN_DATASETS_PAGE).toBeGreaterThanOrEqual(5);
  });

  it("la de un dataset que lee de otros no habla de ninguna conexión, y sus columnas se marcan igual", async () => {
    const created = await createDataset({ db }, ana, {
      workspaceId,
      connectionId: null,
      name: "Sobre las ventas",
      query: 'select * from "ventas"',
      definition: {
        parameters: [],
        columns: [],
        references: [{ name: "ventas", datasetId: sales }],
        summaryOf: null,
      },
    });
    const before = await sheet(ana, created.id);
    expect(before.connection).toBeNull();
    const after = await change(
      ana,
      before.revision,
      [{ column: "monto", class: "sensitive" }],
      created.id,
    );
    expect(after).toMatchObject({
      connection: null,
      columns: [{ column: "monto", class: "sensitive" }],
    });
  });

  it("la página que sigue se pide con el cursor que dio la anterior, y uno inventado no vale", async () => {
    for (let i = 0; i < OPEN_DATASETS_PAGE + 2; i += 1) {
      await newDataset(`Dataset ${String(i).padStart(3, "0")}`, shop);
    }
    const found = await sheet(ana);
    if (found.connection === null) throw new Error("expected a connection");
    const { open } = found.connection;
    expect(open.total).toBe(OPEN_DATASETS_PAGE + 2);
    expect(open.datasets).toHaveLength(OPEN_DATASETS_PAGE);
    if (open.next === null) throw new Error("expected a second page");
    const rest = await openDatasetsPage({ db }, ctxOf(ana), sales, open.next);
    expect(rest.datasets.map((d) => d.name)).toEqual([
      `Dataset ${String(OPEN_DATASETS_PAGE).padStart(3, "0")}`,
      `Dataset ${String(OPEN_DATASETS_PAGE + 1).padStart(3, "0")}`,
    ]);
    expect(rest).toMatchObject({ total: OPEN_DATASETS_PAGE + 2, next: null });

    for (const made of ["no-es-un-cursor", Buffer.from('["a"]').toString("base64url"), ""]) {
      const error = await failure(openDatasetsPage({ db }, ctxOf(ana), sales, made));
      expect(toPublicError(error)).toMatchObject({
        code: "validation_failed",
        details: { reason: "invalid_fields" },
      });
    }
    expect((await failure(openDatasetsPage({ db }, ctxOf(beto), sales, open.next))).code).toBe(
      "forbidden",
    );
  });

  it("un dataset con cualquier política deja de contarse como abierto", async () => {
    const byClass = await newDataset("Con clase", shop, { columns: COLUMNS });
    const byRow = await newDataset("Con fila", shop, { columns: COLUMNS });
    const region = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "region",
      type: "text",
    });
    await change(ana, NO_POLICY, [{ column: "documento", class: "hidden" }], byClass);
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: byRow,
      rows: [{ column: "region", attributeId: region.id }],
      columns: [],
    });
    const found = await sheet(ana);
    expect(found.connection?.open).toEqual({ total: 0, datasets: [], next: null });
    expect(found.connection?.governed).toBe(true);
  });
});

describe("marcar y desmarcar una columna", () => {
  it("la sensible llega vacía y marcada a quien no tiene el permiso, y al desmarcarla vuelve", async () => {
    const before = await run(beto);
    expect(before.rows[0]).toEqual([1, "norte", "Rosa Paz", "100.00", "DOC-1001"]);
    expect(before.columns.some((column) => column.masked)).toBe(false);

    const marked = await change(ana, NO_POLICY, [{ column: "documento", class: "sensitive" }]);
    expect(marked.columns).toEqual([{ column: "documento", class: "sensitive" }]);
    expect(marked.revision).not.toBe(NO_POLICY);
    expect(marked.connection?.governed).toBe(true);

    const forBeto = await run(beto);
    expect(forBeto.columns.at(-1)).toEqual({ name: "documento", type: "text", masked: true });
    expect(forBeto.rows.map((row) => row[4])).toEqual([null, null, null]);
    expect(forBeto.rows[0]?.slice(0, 4)).toEqual([1, "norte", "Rosa Paz", "100.00"]);
    expect(JSON.stringify(forBeto)).not.toMatch(/DOC-100\d/);
    // Whoever has the permission to see sensitive data keeps seeing it.
    expect((await run(ana)).rows[0]).toEqual([1, "norte", "Rosa Paz", "100.00", "DOC-1001"]);

    const unmarked = await change(ana, marked.revision, []);
    expect(unmarked).toMatchObject({ revision: NO_POLICY, columns: [] });
    expect(unmarked.connection?.governed).toBe(false);
    const after = await run(beto);
    expect(after.rows[0]).toEqual([1, "norte", "Rosa Paz", "100.00", "DOC-1001"]);
    expect(after.columns.some((column) => column.masked)).toBe(false);
  });

  it("la oculta no le llega a nadie, tampoco a quien la marcó", async () => {
    await change(ana, NO_POLICY, [{ column: "documento", class: "hidden" }]);
    for (const actor of [ana, beto]) {
      const result = await run(actor);
      expect(result.columns.map((column) => column.name)).toEqual([
        "id",
        "region",
        "vendedora",
        "monto",
      ]);
      expect(JSON.stringify(result)).not.toMatch(/DOC-100\d|documento/);
    }
  });

  it("una columna que viene como normal queda sin clase, y cambiar de clase reemplaza la anterior", async () => {
    const first = await change(ana, NO_POLICY, [
      { column: "documento", class: "sensitive" },
      { column: "monto", class: "normal" },
    ]);
    expect(first.columns).toEqual([{ column: "documento", class: "sensitive" }]);
    const second = await change(ana, first.revision, [
      { column: "documento", class: "hidden" },
      { column: "monto", class: "sensitive" },
    ]);
    expect(second.columns).toEqual([
      { column: "documento", class: "hidden" },
      { column: "monto", class: "sensitive" },
    ]);
  });

  it("la primera clase de una conexión le quita el SQL libre a quien no ve datos sensibles", async () => {
    const target = { workspaceId, connectionId: shop };
    expect(await hasFullConnectionAccess(db, beto, target)).toBe(true);
    const marked = await change(ana, NO_POLICY, [{ column: "documento", class: "sensitive" }]);
    expect(await hasFullConnectionAccess(db, beto, target)).toBe(false);
    expect(await hasFullConnectionAccess(db, ana, target)).toBe(true);
    await change(ana, marked.revision, []);
    expect(await hasFullConnectionAccess(db, beto, target)).toBe(true);
  });

  it("marcar por nombre una columna que la versión publicada no trae la deja sin entregar nada", async () => {
    // It is what the screen warns before saving: the record keeps showing it to be able to remove
    // it.
    const marked = await change(ana, NO_POLICY, [{ column: "sueldo", class: "sensitive" }]);
    expect(marked.columns).toEqual([{ column: "sueldo", class: "sensitive" }]);
    expect(marked.published?.columns?.map((column) => column.name)).not.toContain("sueldo");
    for (const actor of [ana, beto]) {
      expect(toPublicError(await failure(run(actor)))).toMatchObject({
        code: "conflict",
        details: { reason: "access_policy_not_applicable", problem: "column_missing" },
      });
    }
    await change(ana, marked.revision, []);
    expect((await run(beto)).rows).toHaveLength(3);
  });

  it("una columna que la fuente entrega sin nombre se marca con el nombre que le pone el dataset", async () => {
    const saved = normalizeResultColumns(UNNAMED.columns)?.columns ?? [];
    const name = `${UNNAMED_COLUMN_PREFIX}1`;
    expect(saved.map((column) => column.name)).toEqual([name, "region"]);
    const created = await createDataset({ db }, ana, {
      workspaceId,
      connectionId: shop,
      name: "Resumen por región",
      query: 'select * from "tienda"."resumen"',
      definition: { parameters: [], columns: saved, references: [], summaryOf: null },
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });

    const marked = await change(ana, NO_POLICY, [{ column: name, class: "sensitive" }], created.id);
    const masked = await run(beto, created.id);
    expect(masked.columns[0]).toMatchObject({ masked: true });
    expect(masked.rows).toEqual([
      [null, "norte"],
      [null, "sur"],
    ]);
    expect((await run(ana, created.id)).rows[0]).toEqual([2, "norte"]);

    await change(ana, marked.revision, [{ column: name, class: "hidden" }], created.id);
    for (const actor of [ana, beto]) {
      const hidden = await run(actor, created.id);
      expect(hidden.columns.map((column) => column.name)).toEqual(["region"]);
      expect(hidden.rows).toEqual([["norte"], ["sur"]]);
    }
    // The hidden column is not reported as one the source stopped delivering.
    expect((await sheet(ana, created.id)).published?.columns).toHaveLength(2);
  });

  describe("a column without a name, when the query or the source changes (ADR 0349)", () => {
    const place = `${UNNAMED_COLUMN_PREFIX}1`;
    const QUERY = 'select * from "tienda"."resumen"';
    const ANOTHER = `${QUERY} where "region" = 'norte'`;
    const REGION = { column: "region", class: "sensitive" as const };
    const brought = normalizeResultColumns(UNNAMED.columns)?.columns ?? [];
    const blocked = {
      code: "conflict",
      details: { reason: "access_policy_not_applicable", problem: "column_unconfirmed" },
    };

    const publish = async (datasetId: string | null, query: string, columns = brought) => {
      const definition = { parameters: [], columns, references: [], summaryOf: null };
      if (datasetId === null) {
        const created = await createDataset({ db }, ana, {
          workspaceId,
          connectionId: shop,
          name: `Resumen ${randomUUID()}`,
          query,
          definition,
        });
        await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
        return created.id;
      }
      const draft = await openDraft({ db }, ana, { workspaceId, datasetId });
      await saveDraft({ db }, ana, {
        workspaceId,
        datasetId,
        expectedRevision: draft.revision,
        query,
        definition,
      });
      await saveVersion({ db }, ana, { workspaceId, datasetId, publish: true });
      return datasetId;
    };
    const refuses = async (datasetId: string) => {
      for (const actor of [ana, beto]) {
        expect(toPublicError(await failure(run(actor, datasetId)))).toMatchObject(blocked);
      }
    };

    it("delivers nothing with another query until someone confirms it", async () => {
      const id = await publish(null, QUERY);
      const marked = await change(ana, NO_POLICY, [{ column: place, class: "hidden" }], id);
      expect(marked.unconfirmed).toBeUndefined();
      expect((await run(beto, id)).rows).toEqual([["norte"], ["sur"]]);

      // The same query in a new version asks for nothing.
      await publish(id, QUERY);
      expect((await run(beto, id)).rows).toHaveLength(2);

      await publish(id, ANOTHER);
      await refuses(id);
      const asked = await sheet(ana, id);
      expect(asked.unconfirmed).toEqual([place]);

      // Protecting another column does not confirm this one on the way.
      const other = await change(ana, asked.revision, [...asked.columns, REGION], id);
      expect(other.unconfirmed).toEqual([place]);
      await refuses(id);

      const confirmed = await change(ana, other.revision, other.columns, id, {
        confirm: [place],
        version: other.published?.number,
      });
      expect(confirmed.unconfirmed).toBeUndefined();
      expect(confirmed.revision).not.toBe(other.revision);
      expect((await run(ana, id)).rows).toEqual([["norte"]]);
    });

    it("a filter and a class on the same column are confirmed each on its own, and together when asked", async () => {
      const id = await publish(null, QUERY);
      const attribute = await createUserAttribute({ db }, ana, {
        workspaceId,
        key: `lugar_${randomBytes(4).toString("hex")}`,
        type: "text",
      });
      await setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId: attribute.id,
        subject: { userId: ana.userId },
        grant: { all: true },
      });
      await setDatasetAccess({ db }, ana, {
        workspaceId,
        datasetId: id,
        rows: [{ column: place, attributeId: attribute.id }],
        columns: [],
      });
      await publish(id, ANOTHER);
      // The class is new and is set looking at the second version; the filter is still from the first.
      const before = await sheet(ana, id);
      const marked = await change(
        ana,
        before.revision,
        [{ column: place, class: "sensitive" }],
        id,
      );
      expect(marked.unconfirmed).toEqual([place]);
      const other = await change(ana, marked.revision, [...marked.columns, REGION], id);
      expect(other.unconfirmed).toEqual([place]);
      const both = await change(ana, other.revision, other.columns, id, { confirm: [place] });
      expect(both.unconfirmed).toBeUndefined();
    });

    it("what was confirmed looking at an earlier version does not count for the published one", async () => {
      const id = await publish(null, QUERY);
      await publish(id, ANOTHER);
      const late = await change(ana, NO_POLICY, [{ column: place, class: "hidden" }], id, {
        version: 1,
      });
      expect(late.unconfirmed).toEqual([place]);
      await refuses(id);
      // Going back to that query, it does.
      await publish(id, QUERY);
      expect((await run(beto, id)).rows).toHaveLength(2);
    });

    it("delivers nothing if the source brings other columns than those confirmed", async () => {
      const id = await publish(null, QUERY, [...brought, plainColumn("total", "text")]);
      const marked = await change(ana, NO_POLICY, [{ column: place, class: "hidden" }], id);
      expect(marked.unconfirmed).toBeUndefined();
      await refuses(id);
    });

    it("without knowing which columns the version brings, it cannot be confirmed", async () => {
      const id = await publish(null, QUERY, []);
      const marked = await change(ana, NO_POLICY, [{ column: place, class: "hidden" }], id, {
        confirm: [place],
      });
      expect(marked.unconfirmed).toEqual([place]);
      await refuses(id);
    });
  });

  it("cada cambio deja su fila de auditoría con el antes y el después; uno que no cambia nada, ninguna", async () => {
    const marked = await change(eva, NO_POLICY, [{ column: "documento", class: "sensitive" }]);
    const again = await change(eva, marked.revision, [
      { column: "documento", class: "sensitive" },
      { column: "monto", class: "normal" },
    ]);
    expect(again.revision).toBe(marked.revision);
    const rows = await policyAudit();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: eva.userId,
      entityType: "dataset",
      entityId: sales,
      before: { rows: [], columns: [] },
      after: { rows: [], columns: [{ column: "documento", class: "sensitive" }] },
    });
  });
});

describe("las políticas de fila no se tocan", () => {
  it("cambiar las clases deja las políticas de fila como estaban, y quitar las clases también", async () => {
    const region = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "region",
      type: "text",
    });
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: region.id,
      subject: { userId: beto.userId },
      grant: { all: false, values: ["norte"] },
    });
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: sales,
      rows: [{ column: "region", attributeId: region.id }],
      columns: [],
    });
    const start = await sheet(ana);
    expect(start).toMatchObject({ rowPolicies: 1, columns: [] });
    expect(start.revision).not.toBe(NO_POLICY);

    const marked = await change(ana, start.revision, [{ column: "documento", class: "sensitive" }]);
    expect(marked.rowPolicies).toBe(1);
    const forBeto = await run(beto);
    expect(forBeto.rows).toEqual([[1, "norte", "Rosa Paz", "100.00", null]]);

    const unmarked = await change(ana, marked.revision, []);
    expect(unmarked.revision).toBe(start.revision);
    const stored = await getDatasetAccess({ db }, ana, { workspaceId, datasetId: sales });
    expect(stored.rows.map((rule) => [rule.column, rule.attribute])).toEqual([
      ["region", "region"],
    ]);
    expect((await run(beto)).rows).toEqual([[1, "norte", "Rosa Paz", "100.00", "DOC-1001"]]);
  });
});

describe("dos cambios a la vez no se pisan", () => {
  it("quien guarda con una ficha vieja no entra y no cambia nada", async () => {
    const seenByAna = await sheet(ana);
    // Eva marks a column while Ana continues with the record she read earlier.
    const byEva = await change(eva, seenByAna.revision, [{ column: "documento", class: "hidden" }]);

    const error = await failure(
      change(ana, seenByAna.revision, [{ column: "monto", class: "sensitive" }]),
    );
    expect(toPublicError(error)).toMatchObject({
      code: "conflict",
      details: { reason: "stale_access" },
    });
    const now = await sheet(ana);
    expect(now.columns).toEqual([{ column: "documento", class: "hidden" }]);
    expect(now.revision).toBe(byEva.revision);
    expect(await policyAudit()).toHaveLength(1);

    // With the record up to date, Ana's change gets in and keeps Eva's if she sends it.
    const merged = await change(ana, now.revision, [
      { column: "documento", class: "hidden" },
      { column: "monto", class: "sensitive" },
    ]);
    expect(merged.columns).toHaveLength(2);
  });

  it("dos cambios que salen juntos con la misma ficha: entra uno solo", async () => {
    const results = await Promise.allSettled([
      change(ana, NO_POLICY, [{ column: "documento", class: "sensitive" }]),
      change(eva, NO_POLICY, [{ column: "monto", class: "hidden" }]),
    ]);
    const done = results.filter((result) => result.status === "fulfilled");
    const refused = results.filter((result) => result.status === "rejected");
    expect(done).toHaveLength(1);
    expect(refused).toHaveLength(1);
    const reason = refused[0]?.status === "rejected" ? refused[0].reason : undefined;
    expect(isAppError(reason) ? toPublicError(reason) : reason).toMatchObject({
      code: "conflict",
      details: { reason: "stale_access" },
    });
    expect((await sheet(ana)).columns).toHaveLength(1);
    expect(await policyAudit()).toHaveLength(1);
  });

  it("la huella no depende del orden en que se nombran las columnas", async () => {
    const one = await change(ana, NO_POLICY, [
      { column: "monto", class: "sensitive" },
      { column: "documento", class: "hidden" },
    ]);
    const same = await change(ana, one.revision, [
      { column: "documento", class: "hidden" },
      { column: "monto", class: "sensitive" },
    ]);
    expect(same.revision).toBe(one.revision);
    expect(await policyAudit()).toHaveLength(1);
  });
});

describe("lo que no vale", () => {
  it("una columna nombrada dos veces, aunque una venga como normal", async () => {
    const error = await failure(
      change(ana, NO_POLICY, [
        { column: "documento", class: "sensitive" },
        { column: "documento", class: "normal" },
      ]),
    );
    expect(toPublicError(error)).toMatchObject({
      code: "validation_failed",
      details: {
        reason: "invalid_access_policy",
        problems: [{ path: "columns[1].column", problem: "duplicate" }],
      },
    });
    expect((await sheet(ana)).revision).toBe(NO_POLICY);
  });

  it("el cuerpo de la ruta: sin huella, con una clase desconocida, con un nombre vacío o con campos de más", () => {
    const ok = { expectedRevision: NO_POLICY, columns: [{ column: "documento", class: "hidden" }] };
    expect(columnClassesInput.safeParse(ok).success).toBe(true);
    expect(columnClassesInput.safeParse({ columns: ok.columns }).success).toBe(false);
    expect(
      columnClassesInput.safeParse({ ...ok, columns: [{ column: "documento", class: "secreta" }] })
        .success,
    ).toBe(false);
    expect(
      columnClassesInput.safeParse({ ...ok, columns: [{ column: "", class: "hidden" }] }).success,
    ).toBe(false);
    expect(columnClassesInput.safeParse({ ...ok, rows: [] }).success).toBe(false);
  });
});

describe("quién entra", () => {
  it("sin el permiso de administrar el acceso no se lee la ficha ni se cambia nada", async () => {
    expect((await failure(sheet(beto))).code).toBe("forbidden");
    const error = await failure(
      change(beto, NO_POLICY, [{ column: "documento", class: "hidden" }]),
    );
    expect(error.code).toBe("forbidden");
    expect((await sheet(ana)).revision).toBe(NO_POLICY);
    expect(await policyAudit()).toHaveLength(0);
    const refused = await failure(
      listOpenDatasets({ db }, beto, { workspaceId, datasetId: sales, limit: 5 }),
    );
    expect(refused.code).toBe("forbidden");
  });

  it("el dataset de otro espacio no existe para quien pide desde el suyo", async () => {
    const elsewhere = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const owner = await addMember(
      db,
      elsewhere,
      (await insertUser(db, `olga-${uuidv7()}@ejemplo.test`)).id,
      OWNER_ROLE,
    );
    const ctx: ApiContext = { actor: owner, workspaceId: elsewhere };
    expect((await failure(datasetAccessSheet({ db }, ctx, sales))).code).toBe("not_found");
    const error = await failure(
      changeDatasetColumnClasses({ db }, ctx, sales, {
        expectedRevision: NO_POLICY,
        columns: [{ column: "documento", class: "hidden" }],
      }),
    );
    expect(error.code).toBe("not_found");
    expect((await sheet(ana)).revision).toBe(NO_POLICY);
    expect((await failure(sheet(ana, "no-es-un-id"))).code).toBe("not_found");
    const listed = await failure(
      listOpenDatasets({ db }, owner, { workspaceId: elsewhere, datasetId: sales, limit: 5 }),
    );
    expect(listed.code).toBe("not_found");
  });
});
