/**
 * Schema change warning (task 14 of F1, ADR 0038), with the real database and a fake source whose
 * tables can be changed halfway through the test. Everything here is made up.
 */
import { randomBytes } from "node:crypto";
import { createConnectorRegistry } from "@mixto/connectors";
import {
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  type MemoryTable,
  SAMPLE_ADDRESS,
  SAMPLE_CUSTOMERS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
} from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  type DatasetColumn,
  emptyDatasetDefinition,
  normalizeResultColumns,
  OWNER_ROLE,
  plainColumn,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { auditLog, type Database, dataset, datasetDraft, datasetVersion } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createConnection } from "./connections";
import { setDatasetAccess } from "./data-access";
import {
  compareVersions,
  createDataset,
  type DatasetDeps,
  getDataset,
  openDraft,
  publishVersion,
  saveDraft,
  saveVersion,
} from "./datasets";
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

const QUERY = 'select * from "tienda"."clientes"';

let t: TestDatabase;
let db: Database;
let deps: QueryRunDeps;
let datasetDeps: DatasetDeps;
let workspaceId: string;
let ana: Actor;
let connectionId: string;
/** The source tables, which each test can change as the real source would. */
let tables: MemoryTable[];

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

beforeEach(async () => {
  tables = [SAMPLE_CUSTOMERS];
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([createSampleSource({ tables })]));
  const network = createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network;
  deps = {
    db,
    box,
    registry,
    network,
    logger: createLogger({ level: "error", sink: () => undefined }),
    limits: LIMITS,
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    // The cap of queries at once per connection (task 11).
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
  };
  datasetDeps = { db, registry };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const user = await insertUser(db, `ana-${uuidv7()}@ejemplo.test`, "Ana");
  ana = await addMember(db, workspaceId, user.id, OWNER_ROLE);
  connectionId = (
    await createConnection(roomy(deps), ana, {
      workspaceId,
      name: "Tienda",
      connectorId: "memory-sql",
      config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
    })
  ).id;
});

/** Changes the source table, like when someone changes one of its columns. */
function changeSource(change: Partial<MemoryTable>): void {
  tables[0] = { ...SAMPLE_CUSTOMERS, ...change };
}

/** A published dataset whose version saved these columns. */
async function publishedDataset(columns: readonly DatasetColumn[]) {
  const d = await createDataset(datasetDeps, ana, {
    workspaceId,
    connectionId,
    name: `Clientes ${uuidv7().slice(-6)}`,
    query: QUERY,
    definition: { ...emptyDatasetDefinition(), columns: [...columns] },
  });
  const target = { workspaceId, datasetId: d.id };
  await saveVersion(datasetDeps, ana, { ...target, publish: true });
  return target;
}

const CUSTOMER_COLUMNS = [
  plainColumn("nombre", "text"),
  plainColumn("region", "text"),
  plainColumn("compras", "integer"),
];

const runPublished = (target: { datasetId: string }) =>
  runQuery(deps, ana, workspaceId, {
    target: { kind: "dataset", datasetId: target.datasetId, source: "published" },
    params: {},
    origin: "editor",
  });

const runDraft = (target: { datasetId: string }) =>
  runQuery(deps, ana, workspaceId, {
    target: { kind: "dataset", datasetId: target.datasetId, source: "draft" },
    params: {},
    origin: "editor",
  });

const changeOf = async (target: { workspaceId: string; datasetId: string }) =>
  (await getDataset(datasetDeps, ana, target)).schemaChange;

const updatedAtOf = async (datasetId: string) =>
  (await db.select().from(dataset).where(eq(dataset.id, datasetId)))[0]?.updatedAt;

const auditOf = (action: string) =>
  db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, action)))
    .orderBy(asc(auditLog.id));

describe("aviso de cambio de esquema", () => {
  it("una fuente que no cambió no marca nada", async () => {
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    await runPublished(target);
    expect(await changeOf(target)).toBeNull();
    expect(await auditOf("dataset.schema_changed")).toHaveLength(0);
  });

  it("cambiar una columna en la fuente marca el dataset y nombra la columna", async () => {
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    changeSource({
      columns: [
        { name: "nombre", type: "text" },
        { name: "region", type: "text" },
        { name: "pedidos", type: "integer" },
      ],
    });
    const result = await runPublished(target);
    // Whoever runs the query receives what the source delivered, even though it changed.
    expect(result.columns.map((c) => c.name)).toEqual(["nombre", "region", "pedidos"]);

    const change = await changeOf(target);
    expect(change?.versionNumber).toBe(1);
    expect(change?.changes).toEqual([
      { kind: "removed", column: "compras", type: "integer" },
      { kind: "added", column: "pedidos", type: "integer" },
    ]);
    const [entry] = await auditOf("dataset.schema_changed");
    expect(entry?.entityId).toBe(target.datasetId);
  });

  it("un tipo distinto nombra la columna con el antes y el después", async () => {
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    changeSource({
      columns: [
        { name: "nombre", type: "text" },
        { name: "region", type: "text" },
        { name: "compras", type: "decimal" },
      ],
    });
    await runPublished(target);
    expect((await changeOf(target))?.changes).toEqual([
      { kind: "retyped", column: "compras", from: "integer", to: "decimal" },
    ]);
  });

  it("columnas en otro lugar también se avisan", async () => {
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    changeSource({
      columns: [
        { name: "region", type: "text" },
        { name: "nombre", type: "text" },
        { name: "compras", type: "integer" },
      ],
      rows: SAMPLE_CUSTOMERS.rows.map(([a, b, c]) => [b, a, c]),
    });
    await runPublished(target);
    // Two columns that swap places: one is named, the one that moved.
    expect((await changeOf(target))?.changes).toEqual([
      { kind: "moved", column: "region", from: 1, to: 0 },
    ]);
  });

  it("repetir la misma ejecución no repite el aviso ni la auditoría", async () => {
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    changeSource({ columns: [{ name: "nombre", type: "text" }], rows: [] });
    await runPublished(target);
    const first = await changeOf(target);
    await runPublished(target);
    const second = await changeOf(target);
    expect(second).toEqual(first);
    expect(await auditOf("dataset.schema_changed")).toHaveLength(1);
  });

  it("cuando la fuente vuelve a calzar, el aviso se quita", async () => {
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    changeSource({ columns: [{ name: "nombre", type: "text" }], rows: [] });
    await runPublished(target);
    expect(await changeOf(target)).not.toBeNull();
    changeSource({});
    await runPublished(target);
    expect(await changeOf(target)).toBeNull();
    const [row] = await db.select().from(dataset).where(eq(dataset.id, target.datasetId));
    expect(row?.schemaChange).toBeNull();
  });

  it("ejecutar el borrador no marca: cambiar la consulta no es un cambio de la fuente", async () => {
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    changeSource({ columns: [{ name: "nombre", type: "text" }], rows: [] });
    await runDraft(target);
    expect(await changeOf(target)).toBeNull();
  });

  it("un aviso de una versión que ya no es la publicada no se muestra", async () => {
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    changeSource({ columns: [{ name: "nombre", type: "text" }], rows: [] });
    await runPublished(target);
    expect(await changeOf(target)).not.toBeNull();
    // Another version is saved and published, starting from what the source delivers today.
    const draft = await openDraft(datasetDeps, ana, target);
    await saveDraft(datasetDeps, ana, {
      ...target,
      query: `${QUERY} limit 10`,
      definition: { ...draft.definition, columns: [plainColumn("nombre", "text")] },
      expectedRevision: draft.revision,
    });
    const next = await saveVersion(datasetDeps, ana, { ...target });
    expect(next.version.number).toBe(2);
    await publishVersion(datasetDeps, ana, { ...target, versionId: next.version.id });
    expect(await changeOf(target)).toBeNull();
  });

  it("una versión sin columnas guardadas no tiene con qué comparar", async () => {
    const target = await publishedDataset([]);
    changeSource({ columns: [{ name: "nombre", type: "text" }], rows: [] });
    await runPublished(target);
    expect(await changeOf(target)).toBeNull();
  });

  it("los ajustes de quien edita no se toman por un cambio de la fuente", async () => {
    const adjusted = CUSTOMER_COLUMNS.map((c) =>
      c.type === "integer"
        ? {
            ...c,
            label: "Otro nombre",
            format: "number" as const,
            decimals: 2,
            role: "dimension" as const,
          }
        : { ...c, label: "Otro nombre" },
    );
    const target = await publishedDataset(adjusted);
    await runPublished(target);
    expect(await changeOf(target)).toBeNull();
  });
});

describe("lo que la revisión agregó", () => {
  it("marcar o quitar la marca no cambia la fecha de modificación del dataset", async () => {
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    const before = await updatedAtOf(target.datasetId);
    changeSource({ columns: [{ name: "nombre", type: "text" }], rows: [] });
    await runPublished(target);
    expect(await changeOf(target)).not.toBeNull();
    expect(await updatedAtOf(target.datasetId)).toEqual(before);
    changeSource({});
    await runPublished(target);
    expect(await changeOf(target)).toBeNull();
    expect(await updatedAtOf(target.datasetId)).toEqual(before);
  });

  it("un aviso escrito por una versión más nueva de la app no se pisa ni se borra", async () => {
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    const newer = { schemaVersion: 99, lo: "que sea" };
    await db.update(dataset).set({ schemaChange: newer }).where(eq(dataset.id, target.datasetId));
    // This app cannot read it: it does not show it.
    expect(await changeOf(target)).toBeNull();
    changeSource({ columns: [{ name: "nombre", type: "text" }], rows: [] });
    await runPublished(target);
    changeSource({});
    await runPublished(target);
    const [row] = await db.select().from(dataset).where(eq(dataset.id, target.datasetId));
    expect(row?.schemaChange).toEqual(newer);
    expect(await auditOf("dataset.schema_changed")).toHaveLength(0);
  });

  it("un dataset guardado antes de esta tarea (documento de la versión 1) no da falsa alarma", async () => {
    // It is written by hand as the previous app left it: published version and draft at 1.
    const v1 = {
      schemaVersion: 1,
      parameters: [],
      columns: [
        { name: "nombre", type: "text" },
        { name: "region", type: "text" },
        { name: "compras", type: "integer" },
      ],
    };
    const d = await createDataset(datasetDeps, ana, {
      workspaceId,
      connectionId,
      name: `Antiguo ${uuidv7().slice(-6)}`,
      query: QUERY,
    });
    const target = { workspaceId, datasetId: d.id };
    const [version] = await db
      .insert(datasetVersion)
      .values({ workspaceId, datasetId: d.id, number: 1, queryText: QUERY, definition: v1 })
      .returning();
    if (!version) throw new Error("no version");
    await db.update(dataset).set({ publishedVersionId: version.id }).where(eq(dataset.id, d.id));
    await db
      .update(datasetDraft)
      .set({ definition: v1, baseVersionId: version.id })
      .where(eq(datasetDraft.datasetId, d.id));

    // Running the published one with the source unchanged marks nothing.
    await runPublished(target);
    expect(await changeOf(target)).toBeNull();
    // The draft opens at version 2, with no changes relative to the published one.
    const draft = await openDraft(datasetDeps, ana, target);
    expect(draft.dirty).toBe(false);
    expect(draft.definition.columns).toEqual(CUSTOMER_COLUMNS);
    const diff = await compareVersions(datasetDeps, ana, {
      ...target,
      from: { kind: "published" },
      to: { kind: "draft" },
    });
    expect(diff.identical).toBe(true);
    // And if the source changes, the warning names the column as with any other version.
    changeSource({
      columns: [
        { name: "nombre", type: "text" },
        { name: "region", type: "text" },
        { name: "pedidos", type: "integer" },
      ],
    });
    await runPublished(target);
    expect((await changeOf(target))?.changes).toEqual([
      { kind: "removed", column: "compras", type: "integer" },
      { kind: "added", column: "pedidos", type: "integer" },
    ]);
  });
});

describe("nombres de columna vacíos o demasiado largos (ADR 0038)", () => {
  const LONG = "z".repeat(450);

  it("se guardan corregidos y no dan falsa alarma al ejecutar", async () => {
    changeSource({
      columns: [
        { name: "", type: "text" },
        { name: LONG, type: "integer" },
        { name: "   ", type: "text" },
      ],
      rows: [["a", 1, "b"]],
    });
    const normalized = normalizeResultColumns([
      { name: "", type: "text" },
      { name: LONG, type: "integer" },
      { name: "   ", type: "text" },
    ]);
    expect(normalized?.columns.map((c) => c.name)).toEqual([
      "column_1",
      "z".repeat(300),
      "column_3",
    ]);

    const target = await publishedDataset(normalized?.columns ?? []);
    await runPublished(target);
    expect(await changeOf(target)).toBeNull();
  });

  it("si después la fuente le da nombre a una columna vacía, se avisa", async () => {
    changeSource({ columns: [{ name: "", type: "text" }], rows: [["a"]] });
    const target = await publishedDataset([plainColumn("column_1", "text")]);
    await runPublished(target);
    expect(await changeOf(target)).toBeNull();

    changeSource({ columns: [{ name: "etiqueta", type: "text" }], rows: [["a"]] });
    await runPublished(target);
    expect((await changeOf(target))?.changes).toEqual([
      { kind: "removed", column: "column_1", type: "text" },
      { kind: "added", column: "etiqueta", type: "text" },
    ]);
  });
});

describe("columnas ocultas y aviso de cambio", () => {
  /** The usual source with one more column, which nobody has classified. */
  const withSalary = () =>
    changeSource({
      columns: [...SAMPLE_CUSTOMERS.columns, { name: "salario", type: "decimal" }],
      rows: SAMPLE_CUSTOMERS.rows.map((row) => [...row, "1200.50"]),
    });

  const hide = (target: { datasetId: string }, names: readonly string[]) =>
    setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: target.datasetId,
      rows: [],
      columns: names.map((column) => ({ column, class: "hidden" as const })),
    });

  const allNames = CUSTOMER_COLUMNS.map((column) => column.name);

  /** What the previous app left with all columns hidden: the warning, by hand. */
  const seedChange = (datasetId: string, value: unknown) =>
    db.update(dataset).set({ schemaChange: value }).where(eq(dataset.id, datasetId));

  it("con todas las columnas ocultas, una columna nueva en la fuente deja el aviso con `added`", async () => {
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    await hide(target, allNames);
    withSalary();
    const result = await runPublished(target);
    // What is hidden does not arrive; the new does, and that is why the warning has to come out.
    expect(result.columns.map((c) => c.name)).toEqual(["salario"]);
    expect((await changeOf(target))?.changes).toEqual([
      { kind: "added", column: "salario", type: "decimal" },
    ]);
    expect(await auditOf("dataset.schema_changed")).toHaveLength(1);
  });

  it("con todas las columnas ocultas y la fuente igual, no marca nada", async () => {
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    await hide(target, allNames);
    const result = await runPublished(target);
    expect(result.columns).toEqual([]);
    expect(await changeOf(target)).toBeNull();
    expect(await auditOf("dataset.schema_changed")).toHaveLength(0);
  });

  it("ocultar todo no es lo mismo que no tener columnas guardadas", async () => {
    // A version without saved columns still has nothing to compare with.
    const target = await publishedDataset([]);
    await hide(target, allNames);
    withSalary();
    await runPublished(target);
    expect(await changeOf(target)).toBeNull();
  });

  it("con algunas ocultas, solo cuenta lo que le llega a la gente", async () => {
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    await hide(target, ["region"]);
    await runPublished(target);
    expect(await changeOf(target)).toBeNull();
    withSalary();
    await runPublished(target);
    expect((await changeOf(target))?.changes).toEqual([
      { kind: "added", column: "salario", type: "decimal" },
    ]);
  });

  it("un dataset de antes del arreglo, sin aviso guardado: la primera ejecución avisa lo verdadero y nada más", async () => {
    // Before the fix it was not compared with everything hidden: there is no saved warning.
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    await hide(target, allNames);
    await seedChange(target.datasetId, null);
    await runPublished(target);
    expect(await changeOf(target)).toBeNull();
    withSalary();
    await runPublished(target);
    expect((await changeOf(target))?.changes).toEqual([
      { kind: "added", column: "salario", type: "decimal" },
    ]);
  });

  it("un dataset de antes del arreglo con un aviso viejo: se reemplaza por lo que pasa hoy", async () => {
    const target = await publishedDataset(CUSTOMER_COLUMNS);
    await hide(target, allNames);
    const stale = {
      schemaVersion: 1,
      versionNumber: 1,
      detectedAt: "2026-11-01T10:00:00.000Z",
      changes: [{ kind: "removed", column: "compras", type: "integer" }],
    };
    await seedChange(target.datasetId, stale);
    // The source did not change since everything was hidden: the old no longer says anything of
    // what is seen.
    await runPublished(target);
    expect(await changeOf(target)).toBeNull();

    await seedChange(target.datasetId, stale);
    withSalary();
    await runPublished(target);
    expect((await changeOf(target))?.changes).toEqual([
      { kind: "added", column: "salario", type: "decimal" },
    ]);
  });
});
