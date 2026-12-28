/**
 * Contrato de acceso a datos (tarea 25 de F1, ADR 0032): la batería con la base de verdad.
 *
 * Dos personas con distinto alcance (Beto y Caro) contra tres políticas, por cada camino que hoy
 * lleva a los datos: la versión publicada de un dataset, un borrador, una consulta suelta, y los
 * rodeos que quedan (publicar otro dataset, borrar o mover el protegido, el mensaje de la
 * fuente, el historial). Alrededor: quien no tiene ningún atributo, quien administra sin
 * comodín, quien lo ve todo, y un dataset sin política, que se comporta como antes.
 *
 * Las ventas, las personas y los documentos son inventados.
 */
import { createHmac, randomBytes } from "node:crypto";
import { createConnectorRegistry } from "@mixto/connectors";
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
  type DatasetParameter,
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  toPublicError,
  uuidv7,
} from "@mixto/core";
import {
  type Database,
  datasetColumnClass,
  datasetRowPolicy,
  group,
  groupMember,
  listAudit,
  member,
  queryRun,
  userAttributeValue,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Para pasar por la ruta de verdad (`handleApi`) sin sesión ni configuración: quién pide lo pone
// cada prueba, y aquí solo importa qué responde la ruta y qué anota.
vi.mock("./config", () => ({ getConfig: () => ({ LOG_LEVEL: "info" }) }));
vi.mock("./auth", () => ({ getSession: async () => ({ user: { id: "persona-inventada" } }) }));
vi.mock("./access", () => ({
  findMembership: async () => ({ actor: { userId: "persona-inventada" }, workspace: { id: "w" } }),
}));

import { handleApi } from "./api";
import { createConnection } from "./connections";
import {
  createUserAttribute,
  deleteUserAttribute,
  getDatasetAccess,
  hasFullConnectionAccess,
  listAttributeGrants,
  listUserAttributes,
  setAttributeGrant,
  setDatasetAccess,
} from "./data-access";
import {
  createDataset,
  deleteDataset,
  listVersions,
  openDraft,
  publishVersion,
  saveDraft,
  saveVersion,
  updateDataset,
} from "./datasets";
import { fingerprintKey, type QueryRunDeps, type QueryRunRequest, runQuery } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const KEY = fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456");
const CEILING = {
  maxRows: 1000,
  timeoutMs: 10_000,
  maxResultBytes: 1024 * 1024,
  maxBytesRead: 10 ** 9,
};

/** Ventas de una tienda inventada: id, región, sucursal, vendedora, monto, costo y documento. */
const SALES = {
  path: ["tienda", "ventas"],
  kind: "table" as const,
  columns: [
    { name: "id", type: "integer" as const },
    { name: "region", type: "text" as const },
    { name: "sucursal", type: "integer" as const },
    { name: "vendedora", type: "text" as const },
    { name: "monto", type: "decimal" as const },
    { name: "costo", type: "decimal" as const },
    { name: "documento", type: "text" as const },
  ],
  rows: [
    [1, "norte", 10, "Rosa Paz", "100.00", "61.10", "DOC-1001"],
    [2, "norte", 20, "Lola Mar", "200.50", "62.20", "DOC-1002"],
    [3, "sur", 20, "Lola Mar", "300.00", "63.30", "DOC-1003"],
    [4, "sur", 30, "Inés Sol", "400.25", "64.40", "DOC-1004"],
    [5, "centro", 30, "Inés Sol", "500.00", "65.50", "DOC-1005"],
    [6, "centro", 10, "Rosa Paz", "600.75", "66.60", "DOC-1006"],
    [7, null, 10, "Rosa Paz", "700.00", "67.70", "DOC-1007"],
    [8, "oeste", 40, "Alba Río", "800.00", "68.80", "DOC-1008"],
  ],
};
const SALES_SQL = 'select * from "tienda"."ventas"';
const ALL_IDS = [1, 2, 3, 4, 5, 6, 7, 8];
/** Lo que nadie sin permiso debe llegar a ver: costos y documentos. */
const PROTECTED_VALUES = /DOC-100\d|6\d\.\d0/;

let t: TestDatabase;
let db: Database;
let lines: string[];
let deps: QueryRunDeps;
let source: MemorySource;
let workspaceId: string;
/** Propietaria: administra el acceso y tiene el comodín en todo. */
let ana: Actor;
/** Editor de la región norte y la sucursal 10. */
let beto: Actor;
/** Editora que recibe su alcance por un grupo: sur y centro, sucursales 20 y 30. */
let caro: Actor;
/** Editor sin ningún atributo. */
let dani: Actor;
/** Administradora sin ningún atributo: su rol no la exime. */
let eva: Actor;
let governed: string;
let open: string;
let regionId: string;
let branchesId: string;
/** Los tres datasets con política, y uno sin ella en otra conexión. */
let byRegion: string;
let byBranch: string;
let byBoth: string;
let unprotected: string;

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
  query = SALES_SQL,
  author = ana,
): Promise<string> {
  const created = await createDataset({ db }, author, {
    workspaceId,
    connectionId,
    name,
    query,
    definition: { parameters: [], columns: [], references: [], summaryOf: null },
  });
  await saveVersion({ db }, author, { workspaceId, datasetId: created.id, publish: true });
  return created.id;
}

beforeEach(async () => {
  lines = [];
  source = createSampleSource({ tables: [SALES] });
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([source]));
  deps = {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "debug", sink: (line) => lines.push(line) }),
    limits: CEILING,
    fingerprintKey: KEY,
    // El tope de consultas a la vez por conexión (tarea 11).
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  caro = await person("caro", "editor");
  dani = await person("dani", "editor");
  eva = await person("eva", "admin");

  const connect = async (name: string) =>
    (
      await createConnection(roomy(deps), ana, {
        workspaceId,
        name,
        connectorId: "memory-sql",
        config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
  governed = await connect("Tienda");
  open = await connect("Tienda abierta");

  // Los datasets se publican antes de que exista ninguna política.
  byRegion = await newDataset("Ventas por región", governed);
  byBranch = await newDataset("Ventas por sucursal", governed);
  byBoth = await newDataset("Ventas por región y sucursal", governed);
  unprotected = await newDataset("Ventas sin política", open);

  regionId = (await createUserAttribute({ db }, ana, { workspaceId, key: "region", type: "text" }))
    .id;
  branchesId = (
    await createUserAttribute({ db }, ana, { workspaceId, key: "sucursales", type: "number" })
  ).id;
  const [south] = await db.insert(group).values({ workspaceId, name: "Zona sur" }).returning();
  if (!south) throw new Error("group");
  await db.insert(groupMember).values({ workspaceId, groupId: south.id, userId: caro.userId });

  const grant = (
    attributeId: string,
    subject: { userId: string } | { groupId: string },
    values: readonly unknown[] | "all",
  ) =>
    setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId,
      subject,
      grant: values === "all" ? { all: true } : { all: false, values },
    });
  await grant(regionId, { userId: ana.userId }, "all");
  await grant(branchesId, { userId: ana.userId }, "all");
  await grant(regionId, { userId: beto.userId }, ["norte"]);
  await grant(branchesId, { userId: beto.userId }, [10]);
  await grant(regionId, { groupId: south.id }, ["sur", "centro"]);
  await grant(branchesId, { groupId: south.id }, ["20", "30.0"]);

  // Las tres políticas.
  const region = { column: "region", attributeId: regionId };
  const branch = { column: "sucursal", attributeId: branchesId };
  const policy = (datasetId: string, rows: (typeof region)[], columns: ClassRule[] = []) =>
    setDatasetAccess({ db }, ana, { workspaceId, datasetId, rows, columns });
  await policy(byRegion, [region]);
  await policy(byBranch, [branch]);
  await policy(
    byBoth,
    [region, branch],
    [
      { column: "documento", class: "sensitive" },
      { column: "costo", class: "hidden" },
    ],
  );
});

type ClassRule = { column: string; class: "normal" | "sensitive" | "hidden" };

const published = (datasetId: string): QueryRunRequest => ({
  target: { kind: "dataset", datasetId, source: "published" },
  params: {},
  origin: "editor",
});
const draft = (datasetId: string): QueryRunRequest => ({
  target: { kind: "dataset", datasetId, source: "draft" },
  params: {},
  origin: "editor",
});
const adHoc = (connectionId: string, text = SALES_SQL): QueryRunRequest => ({
  target: { kind: "ad_hoc", connectionId, text, parameters: [] },
  params: {},
  origin: "editor",
});

const run = (actor: Actor, request: QueryRunRequest) => runQuery(deps, actor, workspaceId, request);
const idsOf = async (actor: Actor, request: QueryRunRequest) =>
  (await run(actor, request)).rows.map((row) => row[0]);

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return error;
  }
  throw new Error("expected an error");
}

const runs = () => db.select().from(queryRun).where(eq(queryRun.workspaceId, workspaceId));

describe("dos personas, tres políticas: la versión publicada", () => {
  /**
   * Escrita a mano, fila por fila de la tabla de ventas: qué ids recibe cada persona de cada
   * dataset. Beto: región norte, sucursal 10. Caro (por su grupo): sur y centro, sucursales 20
   * y 30.
   */
  const MATRIX = [
    { who: "Beto", policy: "por región", ids: [1, 2] },
    { who: "Beto", policy: "por sucursal", ids: [1, 6, 7] },
    { who: "Beto", policy: "por región y sucursal", ids: [1] },
    { who: "Caro", policy: "por región", ids: [3, 4, 5, 6] },
    { who: "Caro", policy: "por sucursal", ids: [2, 3, 4, 5] },
    { who: "Caro", policy: "por región y sucursal", ids: [3, 4, 5] },
  ] as const;
  const actorOf = (who: string) => (who === "Beto" ? beto : caro);
  const datasetOf = (policy: string) =>
    policy === "por región" ? byRegion : policy === "por sucursal" ? byBranch : byBoth;

  it.each(MATRIX)("$who, política $policy: recibe $ids", async ({ who, policy, ids }) => {
    const result = await run(actorOf(who), published(datasetOf(policy)));
    expect(result.rows.map((row) => row[0])).toEqual(ids);
    expect(result).toMatchObject({ truncated: false, origin: "source" });
  });

  it("las dos personas nunca reciben la misma respuesta, y ninguna recibe una fila ajena", async () => {
    for (const datasetId of [byRegion, byBranch, byBoth]) {
      const forBeto = await run(beto, published(datasetId));
      const forCaro = await run(caro, published(datasetId));
      expect(forBeto.rows).not.toEqual(forCaro.rows);
    }
    // La fila sin región y la de una región que nadie tiene no llegan por región a ninguno.
    for (const actor of [beto, caro]) {
      const ids = await idsOf(actor, published(byRegion));
      expect(ids).not.toContain(7);
      expect(ids).not.toContain(8);
    }
  });

  it("cerrado por defecto: sin atributo no se recibe ninguna fila, tampoco administrando", async () => {
    for (const actor of [dani, eva]) {
      for (const datasetId of [byRegion, byBranch, byBoth]) {
        const result = await run(actor, published(datasetId));
        expect(result.rows).toEqual([]);
        // Las columnas sí llegan: la forma del resultado es la misma para todos.
        expect(result.columns.map((column) => column.name)).toContain("region");
      }
    }
  });

  it("con el comodín se reciben todas las filas", async () => {
    for (const datasetId of [byRegion, byBranch, byBoth]) {
      expect(await idsOf(ana, published(datasetId))).toEqual(ALL_IDS);
    }
  });

  it("el límite de filas cuenta las filas de la persona, no las de la tabla", async () => {
    // Caro recibe por región las filas 3, 4, 5 y 6: con un tope de cuatro no sale cortado,
    // aunque la tabla tenga ocho.
    const exact = await run(caro, { ...published(byRegion), limits: { maxRows: 4 } });
    expect(exact.rows.map((row) => row[0])).toEqual([3, 4, 5, 6]);
    expect(exact.truncated).toBe(false);
    const cut = await run(caro, { ...published(byRegion), limits: { maxRows: 2 } });
    expect(cut.rows.map((row) => row[0])).toEqual([3, 4]);
    expect(cut).toMatchObject({ truncated: true, truncatedBy: "rows" });
  });
});

describe("clases de columna", () => {
  it("la oculta no llega a nadie; la sensible llega vacía y marcada a quien no tiene el permiso", async () => {
    for (const actor of [beto, caro]) {
      const result = await run(actor, published(byBoth));
      expect(result.columns).toEqual([
        { name: "id", type: "integer" },
        { name: "region", type: "text" },
        { name: "sucursal", type: "integer" },
        { name: "vendedora", type: "text" },
        { name: "monto", type: "decimal" },
        { name: "documento", type: "text", masked: true },
      ]);
      expect(result.rows.length).toBeGreaterThan(0);
      expect(result.rows.every((row) => row.length === 6 && row[5] === null)).toBe(true);
      expect(JSON.stringify(result)).not.toMatch(PROTECTED_VALUES);
      expect(JSON.stringify(result)).not.toContain("costo");
    }
  });

  it("quien tiene el permiso ve la sensible; la oculta tampoco le llega", async () => {
    const result = await run(ana, published(byBoth));
    expect(result.columns.map((column) => column.name)).toEqual([
      "id",
      "region",
      "sucursal",
      "vendedora",
      "monto",
      "documento",
    ]);
    expect(result.columns.some((column) => column.masked)).toBe(false);
    expect(result.rows[0]).toEqual([1, "norte", 10, "Rosa Paz", "100.00", "DOC-1001"]);
    expect(JSON.stringify(result)).not.toMatch(/6\d\.\d0/);
  });

  it("el permiso solo no da filas: una administradora sin atributo ve columnas y nada más", async () => {
    const result = await run(eva, published(byBoth));
    expect(result.rows).toEqual([]);
    expect(result.columns.find((column) => column.name === "documento")).toEqual({
      name: "documento",
      type: "text",
    });
  });
});

describe("SQL libre: una consulta suelta y un borrador", () => {
  it("no corre para quien no ve toda la conexión, y no llega a la fuente", async () => {
    for (const actor of [beto, caro, dani, eva]) {
      for (const request of [adHoc(governed), draft(byRegion), draft(byBoth)]) {
        if (request.target.kind === "dataset") {
          // Cada quien tiene su borrador, que parte de lo publicado.
          await openDraft({ db }, actor, { workspaceId, datasetId: request.target.datasetId });
        }
        const error = await failure(run(actor, request));
        expect(toPublicError(error)).toMatchObject({
          code: "forbidden",
          details: { reason: "data_access_restricted" },
        });
      }
    }
    expect(source.activity.queries).toBe(0);
    expect(source.activity.openSessions).toBe(0);
    // Cada intento queda en el historial, como rechazado.
    const recorded = await runs();
    expect(recorded).toHaveLength(12);
    expect(recorded.every((row) => row.status === "failed" && row.errorCode === "forbidden")).toBe(
      true,
    );
    expect(recorded.every((row) => row.rowCount === null)).toBe(true);
  });

  it("corre entero para quien ve toda la conexión", async () => {
    const loose = await run(ana, adHoc(governed));
    expect(loose.rows.map((row) => row[0])).toEqual(ALL_IDS);
    expect(loose.columns.map((column) => column.name)).toContain("costo");
    expect(loose.rows[0]).toEqual([1, "norte", 10, "Rosa Paz", "100.00", "61.10", "DOC-1001"]);
    expect(await idsOf(ana, draft(byBoth))).toEqual(ALL_IDS);
  });

  it("ver toda la conexión pide el comodín en cada atributo y, con columnas protegidas, el permiso", async () => {
    const full = (actor: Actor, connectionId = governed) =>
      hasFullConnectionAccess(db, actor, { workspaceId, connectionId });
    expect(await full(ana)).toBe(true);
    expect(await Promise.all([beto, caro, dani, eva].map((actor) => full(actor)))).toEqual([
      false,
      false,
      false,
      false,
    ]);
    // Beto con los dos comodines sigue sin el permiso de ver datos sensibles.
    for (const attributeId of [regionId, branchesId]) {
      await setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId,
        subject: { userId: beto.userId },
        grant: { all: true },
      });
    }
    expect(await full(beto)).toBe(false);
    // Eva tiene el permiso por su rol: con los dos comodines ya ve todo.
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: regionId,
      subject: { userId: eva.userId },
      grant: { all: true },
    });
    expect(await full(eva)).toBe(false);
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: branchesId,
      subject: { userId: eva.userId },
      grant: { all: true },
    });
    expect(await full(eva)).toBe(true);
    expect(await idsOf(eva, adHoc(governed))).toEqual(ALL_IDS);
    // Sin columnas protegidas en la conexión, a Beto le bastan los comodines.
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: byBoth,
      rows: [{ column: "region", attributeId: regionId }],
      columns: [],
    });
    expect(await full(beto)).toBe(true);
  });

  it("con un actor de otro espacio no se decide nada", async () => {
    expect(
      await hasFullConnectionAccess(db, beto, { workspaceId, connectionId: "no-es-un-id" }),
    ).toBe(false);
    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const error = await failure(
      hasFullConnectionAccess(db, beto, { workspaceId: other, connectionId: governed }),
    );
    expect(error.code).toBe("forbidden");
  });
});

describe("los rodeos", () => {
  it("publicar otro dataset sobre la misma conexión pide ver toda la conexión", async () => {
    const created = await createDataset({ db }, beto, {
      workspaceId,
      connectionId: governed,
      name: "Todas las ventas, por si acaso",
      query: SALES_SQL,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    const target = { workspaceId, datasetId: created.id };
    const direct = await failure(saveVersion({ db }, beto, { ...target, publish: true }));
    expect(direct.details.reason).toBe("data_access_restricted");
    // Guardar la versión sin publicarla no expone nada: se puede.
    const saved = await saveVersion({ db }, beto, target);
    expect(saved.published).toBe(false);
    const later = await failure(
      publishVersion({ db }, beto, { ...target, versionId: saved.version.id }),
    );
    expect(later.details.reason).toBe("data_access_restricted");
    // Y lo que no se publicó no se puede leer.
    const unread = await failure(run(beto, published(created.id)));
    expect(unread.details.reason).toBe("not_published");

    // Quien ve toda la conexión sí lo publica; es su decisión dejarlo sin política.
    await publishVersion({ db }, ana, { ...target, versionId: saved.version.id });
    expect(await idsOf(beto, published(created.id))).toEqual(ALL_IDS);
  });

  it("borrar o mover un dataset de la conexión pide ver toda la conexión", async () => {
    for (const datasetId of [byRegion, byBoth]) {
      const removed = await failure(deleteDataset({ db }, beto, { workspaceId, datasetId }));
      expect(removed.details.reason).toBe("data_access_restricted");
      const moved = await failure(
        updateDataset({ db }, beto, { workspaceId, datasetId, connectionId: open }),
      );
      expect(moved.details.reason).toBe("data_access_restricted");
    }
    // Traer a la conexión protegida un dataset de otra, tampoco.
    const brought = await failure(
      updateDataset({ db }, beto, { workspaceId, datasetId: unprotected, connectionId: governed }),
    );
    expect(brought.details.reason).toBe("data_access_restricted");
    // Cambiarle el nombre no toca los datos: se puede.
    await updateDataset({ db }, beto, { workspaceId, datasetId: byRegion, name: "Ventas" });
    expect(await idsOf(beto, published(byRegion))).toEqual([1, 2]);
    await deleteDataset({ db }, ana, { workspaceId, datasetId: byRegion });
  });

  it("volver a una versión anterior, o publicar una nueva, no quita la política", async () => {
    const target = { workspaceId, datasetId: byRegion };
    await saveDraft({ db }, ana, {
      ...target,
      expectedRevision: (await openDraft({ db }, ana, target)).revision,
      query: `${SALES_SQL} where "sucursal" = {{sucursal}}`,
      definition: {
        parameters: [
          {
            name: "sucursal",
            label: null,
            required: true,
            type: "number",
            default: 10,
            validation: { min: null, max: null, integer: true },
          },
        ],
        columns: [],
        references: [],
        summaryOf: null,
      },
    });
    const second = await saveVersion({ db }, ana, { ...target, publish: true });
    expect(second.version.number).toBe(2);
    // La versión nueva filtra por sucursal; la política sigue filtrando por región.
    expect(await idsOf(beto, published(byRegion))).toEqual([1]);
    expect(await idsOf(caro, published(byRegion))).toEqual([6]);

    const versions = await listVersions({ db }, ana, target);
    const first = versions.find((version) => version.number === 1);
    if (!first) throw new Error("version 1");
    await publishVersion({ db }, ana, { ...target, versionId: first.id });
    expect(await idsOf(beto, published(byRegion))).toEqual([1, 2]);
  });

  it("el mensaje de la fuente va solo a quien ve toda la conexión", async () => {
    // Un dataset con política cuya consulta falla en la fuente: el mensaje podría repetir un
    // valor de una fila ajena.
    const broken = await newDataset("Ventas rotas", governed, 'select * from "tienda"."no_existe"');
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: broken,
      rows: [{ column: "region", attributeId: regionId }],
      columns: [],
    });
    const forBeto = toPublicError(await failure(run(beto, published(broken))));
    expect(forBeto).toMatchObject({ code: "source_error", details: { errorClass: "syntax" } });
    expect(forBeto.details).not.toHaveProperty("sourceError");
    expect(JSON.stringify(forBeto)).not.toContain("no_existe");

    const forAna = toPublicError(await failure(run(ana, published(broken))));
    expect(forAna.details).toMatchObject({
      sourceError: { sourceMessage: "relation tienda.no_existe does not exist" },
    });
  });

  it("un dataset sin política, con un error en la fuente, responde como antes", async () => {
    const broken = await newDataset("Abiertas rotas", open, 'select * from "tienda"."no_existe"');
    const shown = toPublicError(await failure(run(beto, published(broken))));
    expect(shown.details).toMatchObject({
      sourceError: { sourceMessage: "relation tienda.no_existe does not exist" },
    });
  });

  it("una política que no calza con el resultado no entrega nada, y no nombra columnas a cualquiera", async () => {
    // La versión nueva ya no trae la columna que la política protege.
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: byBoth,
      rows: [{ column: "zona", attributeId: regionId }],
      columns: [{ column: "sueldo", class: "sensitive" }],
    });
    for (const actor of [beto, caro, dani]) {
      const shown = toPublicError(await failure(run(actor, published(byBoth))));
      expect(shown).toMatchObject({
        code: "conflict",
        details: { reason: "access_policy_not_applicable", problem: "column_missing" },
      });
      expect(shown.details).not.toHaveProperty("columns");
    }
    const forAna = toPublicError(await failure(run(ana, published(byBoth))));
    expect(forAna.details).toMatchObject({
      reason: "access_policy_not_applicable",
      problem: "column_missing",
      columns: ["sueldo", "zona"],
    });

    // El tipo también cuenta: una política de texto sobre una columna de números.
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: byBoth,
      rows: [{ column: "sucursal", attributeId: regionId }],
      columns: [],
    });
    const mistyped = toPublicError(await failure(run(ana, published(byBoth))));
    expect(mistyped.details).toMatchObject({ problem: "column_type", columns: ["sucursal"] });
    const recorded = (await runs()).at(-1);
    expect(recorded).toMatchObject({
      status: "failed",
      errorCode: "conflict",
      error: { reason: "access_policy_not_applicable", problem: "column_type" },
    });
  });

  it("ni el historial ni el registro guardan filas o valores protegidos", async () => {
    await run(beto, published(byBoth));
    await run(caro, published(byRegion));
    await failure(run(beto, adHoc(governed)));
    expect(JSON.stringify(await runs())).not.toMatch(PROTECTED_VALUES);
    expect(lines.join("\n")).not.toMatch(PROTECTED_VALUES);
    expect(lines.join("\n")).not.toContain("Rosa Paz");
    const [first] = await runs();
    // Se anota cuántas filas recibió la persona, no cuántas tiene la tabla.
    expect(first).toMatchObject({ status: "succeeded", rowCount: 1, userId: beto.userId });
  });

  it("un cambio de alcance vale desde la consulta siguiente", async () => {
    expect(await idsOf(beto, published(byRegion))).toEqual([1, 2]);
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: regionId,
      subject: { userId: beto.userId },
      grant: { all: false, values: ["sur"] },
    });
    expect(await idsOf(beto, published(byRegion))).toEqual([3, 4]);
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: regionId,
      subject: { userId: beto.userId },
      grant: { all: false, values: [] },
    });
    expect(await idsOf(beto, published(byRegion))).toEqual([]);
    // Salir del grupo quita lo que el grupo daba.
    await db.delete(groupMember).where(eq(groupMember.userId, caro.userId));
    expect(await idsOf(caro, published(byRegion))).toEqual([]);
  });
});

describe("sin política, todo es como antes", () => {
  it("un dataset sin política entrega todo a quien puede ejecutarlo", async () => {
    for (const actor of [ana, beto, caro, dani, eva]) {
      const result = await run(actor, published(unprotected));
      expect(result.rows).toHaveLength(8);
      expect(result.columns).toEqual(SALES.columns);
      expect(result.rows[0]).toEqual([1, "norte", 10, "Rosa Paz", "100.00", "61.10", "DOC-1001"]);
    }
  });

  it("una conexión sin políticas corre SQL libre para quien edita consultas", async () => {
    for (const actor of [beto, dani]) {
      expect(await idsOf(actor, adHoc(open))).toEqual(ALL_IDS);
      await openDraft({ db }, actor, { workspaceId, datasetId: unprotected });
      expect(await idsOf(actor, draft(unprotected))).toEqual(ALL_IDS);
    }
    const created = await createDataset({ db }, dani, {
      workspaceId,
      connectionId: open,
      name: "Otro sin política",
      query: SALES_SQL,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, dani, { workspaceId, datasetId: created.id, publish: true });
    expect(await idsOf(dani, draft(created.id))).toEqual(ALL_IDS);
    await deleteDataset({ db }, dani, { workspaceId, datasetId: created.id });
  });

  it("la huella de una consulta sin política es la de antes de este contrato", async () => {
    const result = await run(beto, published(unprotected));
    const before = createHmac("sha256", KEY)
      .update(JSON.stringify({ params: {}, context: {} }), "utf8")
      .digest("hex");
    const [recorded] = await runs();
    expect(recorded?.id).toBe(result.runId);
    expect(recorded?.paramsHash).toBe(before);
  });

  it("quitar la política devuelve el dataset y la conexión a como estaban", async () => {
    for (const datasetId of [byRegion, byBranch, byBoth]) {
      await setDatasetAccess({ db }, ana, { workspaceId, datasetId, rows: [], columns: [] });
    }
    expect(await idsOf(dani, published(byBoth))).toEqual(ALL_IDS);
    expect(await idsOf(dani, adHoc(governed))).toEqual(ALL_IDS);
    expect((await run(dani, published(byBoth))).columns).toEqual(SALES.columns);
  });

  it("un dataset sin política en una conexión protegida sigue abierto: es un límite conocido", async () => {
    const loose = await newDataset("Ventas sin proteger", governed);
    expect(await idsOf(dani, published(loose))).toEqual(ALL_IDS);
  });
});

describe("la huella para la caché", () => {
  const hashOf = async (actor: Actor, request: QueryRunRequest) => {
    const result = await run(actor, request);
    const [recorded] = await db.select().from(queryRun).where(eq(queryRun.id, result.runId));
    return recorded?.paramsHash ?? "";
  };

  it("dos personas con distinto acceso nunca dan la misma huella", async () => {
    for (const datasetId of [byRegion, byBranch, byBoth]) {
      const hashes = await Promise.all(
        [ana, beto, caro, dani].map((actor) => hashOf(actor, published(datasetId))),
      );
      expect(new Set(hashes).size).toBe(4);
      expect(hashes.every((hash) => /^[0-9a-f]{64}$/.test(hash))).toBe(true);
    }
  });

  it("dos personas con el mismo alcance dan la misma: es por alcance, no por persona", async () => {
    const fede = await addMember(
      db,
      workspaceId,
      (await insertUser(db, `fede-${uuidv7()}@ejemplo.test`)).id,
      "editor",
    );
    // El mismo alcance de Beto, pero dado en otro orden, repetido y con otra escritura.
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: regionId,
      subject: { userId: fede.userId },
      grant: { all: false, values: ["norte", "norte"] },
    });
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: branchesId,
      subject: { userId: fede.userId },
      grant: { all: false, values: ["010.0"] },
    });
    for (const datasetId of [byRegion, byBranch, byBoth]) {
      expect(await hashOf(fede, published(datasetId))).toBe(
        await hashOf(beto, published(datasetId)),
      );
    }
    // Quienes no reciben filas comparten entre sí, y con nadie más.
    expect(await hashOf(dani, published(byRegion))).toBe(await hashOf(eva, published(byRegion)));
  });

  it("cambiar el alcance o la política cambia la huella", async () => {
    const before = await hashOf(beto, published(byBoth));
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: regionId,
      subject: { userId: beto.userId },
      grant: { all: false, values: ["norte", "sur"] },
    });
    const wider = await hashOf(beto, published(byBoth));
    expect(wider).not.toBe(before);
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: byBoth,
      rows: [
        { column: "region", attributeId: regionId },
        { column: "sucursal", attributeId: branchesId },
      ],
      columns: [{ column: "documento", class: "hidden" }],
    });
    expect(await hashOf(beto, published(byBoth))).not.toBe(wider);
  });
});

describe("administrar el acceso a datos", () => {
  it("solo quien tiene el permiso define atributos, valores y políticas", async () => {
    const attempts = (actor: Actor) => [
      () => listUserAttributes({ db }, actor, workspaceId),
      () => createUserAttribute({ db }, actor, { workspaceId, key: "area", type: "text" }),
      () => deleteUserAttribute({ db }, actor, { workspaceId, attributeId: regionId }),
      () => listAttributeGrants({ db }, actor, { workspaceId, attributeId: regionId }),
      () =>
        setAttributeGrant({ db }, actor, {
          workspaceId,
          attributeId: regionId,
          subject: { userId: actor.userId },
          grant: { all: true },
        }),
      () => getDatasetAccess({ db }, actor, { workspaceId, datasetId: byRegion }),
      () =>
        setDatasetAccess({ db }, actor, {
          workspaceId,
          datasetId: byRegion,
          rows: [],
          columns: [],
        }),
    ];
    for (const actor of [beto, dani]) {
      for (const attempt of attempts(actor)) {
        expect((await failure(attempt())).code).toBe("forbidden");
      }
    }
    // Nada cambió: Beto sigue con su alcance y la política sigue puesta.
    expect(await idsOf(beto, published(byRegion))).toEqual([1, 2]);
    // Una administradora sí puede, también darse el comodín a sí misma: queda en la auditoría.
    await setAttributeGrant({ db }, eva, {
      workspaceId,
      attributeId: regionId,
      subject: { userId: eva.userId },
      grant: { all: true },
    });
    expect(await idsOf(eva, published(byRegion))).toEqual(ALL_IDS);
    // Y nadie administra el acceso de otro espacio.
    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    expect(
      (
        await failure(
          createUserAttribute({ db }, ana, { workspaceId: other, key: "a", type: "text" }),
        )
      ).code,
    ).toBe("forbidden");
  });

  it("un atributo: clave llana, sin repetir, y no se borra mientras una política lo use", async () => {
    expect(
      (await listUserAttributes({ db }, ana, workspaceId)).map((a) => [a.key, a.type]),
    ).toEqual([
      ["region", "text"],
      ["sucursales", "number"],
    ]);
    for (const key of ["Region", "con espacio", "", "1a"]) {
      const error = await failure(
        createUserAttribute({ db }, ana, { workspaceId, key, type: "text" }),
      );
      expect(error.details).toMatchObject({ reason: "invalid_fields" });
    }
    const taken = await failure(
      createUserAttribute({ db }, ana, { workspaceId, key: "region", type: "number" }),
    );
    expect(taken).toMatchObject({ code: "conflict", details: { reason: "key_taken" } });
    const badType = await failure(
      createUserAttribute({ db }, ana, { workspaceId, key: "fecha", type: "date" as never }),
    );
    expect(badType.code).toBe("validation_failed");

    const inUse = await failure(
      deleteUserAttribute({ db }, ana, { workspaceId, attributeId: regionId }),
    );
    expect(inUse).toMatchObject({ code: "conflict", details: { reason: "in_use", datasets: 2 } });
    for (const datasetId of [byRegion, byBoth]) {
      await setDatasetAccess({ db }, ana, { workspaceId, datasetId, rows: [], columns: [] });
    }
    await deleteUserAttribute({ db }, ana, { workspaceId, attributeId: regionId });
    const left = await db
      .select()
      .from(userAttributeValue)
      .where(eq(userAttributeValue.attributeId, regionId));
    expect(left).toEqual([]);
    const gone = await failure(
      deleteUserAttribute({ db }, ana, { workspaceId, attributeId: regionId }),
    );
    expect(gone.code).toBe("not_found");
  });

  it("los valores se guardan en la forma de su tipo, y fijarlos reemplaza los de antes", async () => {
    const set = (attributeId: string, values: readonly unknown[]) =>
      setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId,
        subject: { userId: dani.userId },
        grant: { all: false, values },
      });
    expect(await set(branchesId, ["007", 12, "12.0", "3.50"])).toEqual({
      all: false,
      values: ["12", "3.5", "7"],
    });
    expect(await set(branchesId, ["40"])).toEqual({ all: false, values: ["40"] });
    expect(await idsOf(dani, published(byBranch))).toEqual([8]);
    for (const bad of [["doce"], [1.5], [null], ["1e3"], [""]]) {
      const error = await failure(set(branchesId, bad));
      expect(error.details).toMatchObject({
        reason: "invalid_fields",
        problems: [{ field: "values[0]", problem: "invalid" }],
      });
    }
    for (const bad of [[""], [12], ["con\nsalto"], ["x".repeat(201)]]) {
      expect((await failure(set(regionId, bad))).code).toBe("validation_failed");
    }
    const many = Array.from({ length: 501 }, (_, n) => `r${n}`);
    expect((await failure(set(regionId, many))).details).toMatchObject({
      problems: [{ field: "values", problem: "too_many" }],
    });
    // Un valor que no vale no cambia nada de lo que había.
    expect(await idsOf(dani, published(byBranch))).toEqual([8]);

    const grants = await listAttributeGrants({ db }, ana, { workspaceId, attributeId: branchesId });
    expect(grants).toContainEqual({ subject: { userId: ana.userId }, grant: { all: true } });
    expect(grants).toContainEqual({
      subject: { userId: dani.userId },
      grant: { all: false, values: ["40"] },
    });
    expect(grants).toHaveLength(4);
  });

  it("un valor se da solo a una persona o a un grupo de este espacio", async () => {
    const stranger = await insertUser(db, `nadie-${uuidv7()}@ejemplo.test`);
    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const [foreign] = await db
      .insert(group)
      .values({ workspaceId: other, name: "Ajeno" })
      .returning();
    for (const subject of [
      { userId: stranger.id },
      { userId: "no-es-un-id" },
      { groupId: foreign?.id ?? "" },
      { groupId: uuidv7() },
    ]) {
      const error = await failure(
        setAttributeGrant({ db }, ana, {
          workspaceId,
          attributeId: regionId,
          subject,
          grant: { all: true },
        }),
      );
      expect(error.code).toBe("not_found");
    }
    const missing = await failure(
      setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId: uuidv7(),
        subject: { userId: beto.userId },
        grant: { all: true },
      }),
    );
    expect(missing.code).toBe("not_found");
  });

  it("la política de un dataset se fija entera, y se revisa antes de guardarla", async () => {
    expect(await getDatasetAccess({ db }, ana, { workspaceId, datasetId: byBoth })).toEqual({
      rows: [
        {
          column: "region",
          attributeId: regionId,
          attribute: "region",
          attributeType: "text",
          operator: "in",
        },
        {
          column: "sucursal",
          attributeId: branchesId,
          attribute: "sucursales",
          attributeType: "number",
          operator: "in",
        },
      ],
      columns: [
        { column: "costo", class: "hidden" },
        { column: "documento", class: "sensitive" },
      ],
    });
    const set = (rows: { column: string; attributeId: string }[], columns: ClassRule[] = []) =>
      setDatasetAccess({ db }, ana, { workspaceId, datasetId: byBoth, rows, columns });

    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const elsewhere = await addMember(
      db,
      other,
      (await insertUser(db, `otra-${uuidv7()}@ejemplo.test`)).id,
      OWNER_ROLE,
    );
    const foreign = await createUserAttribute({ db }, elsewhere, {
      workspaceId: other,
      key: "region",
      type: "text",
    });
    for (const attributeId of [uuidv7(), "no-es-un-id", foreign.id]) {
      const error = await failure(set([{ column: "region", attributeId }]));
      expect(error.details).toMatchObject({ reason: "invalid_fields" });
      expect(JSON.stringify(error.details)).toContain("unknown_attribute");
    }
    const region = { column: "region", attributeId: regionId };
    const invalid = await failure(
      set(
        [region, region, { column: "", attributeId: branchesId }],
        [
          { column: "costo", class: "hidden" },
          { column: "costo", class: "sensitive" },
        ],
      ),
    );
    expect(invalid.details).toMatchObject({
      reason: "invalid_access_policy",
      problems: [
        { path: "rows[1]", problem: "duplicate" },
        { path: "rows[2].column", problem: "invalid" },
        { path: "columns[1].column", problem: "duplicate" },
      ],
    });
    expect((await failure(set([], [{ column: "x", class: "secreta" as never }]))).code).toBe(
      "validation_failed",
    );
    // Nada de lo rechazado cambió la política.
    expect(await idsOf(beto, published(byBoth))).toEqual([1]);

    // Una clase `normal` es no tener clase; lo que no se manda, se quita.
    const next = await set(
      [region],
      [
        { column: "documento", class: "normal" },
        { column: "monto", class: "sensitive" },
      ],
    );
    expect(next).toEqual({
      rows: [expect.objectContaining({ column: "region", attribute: "region" })],
      columns: [{ column: "monto", class: "sensitive" }],
    });
    expect(
      await db.select().from(datasetRowPolicy).where(eq(datasetRowPolicy.datasetId, byBoth)),
    ).toHaveLength(1);
    expect(
      await db.select().from(datasetColumnClass).where(eq(datasetColumnClass.datasetId, byBoth)),
    ).toHaveLength(1);
    const result = await run(beto, published(byBoth));
    expect(result.rows[0]).toEqual([1, "norte", 10, "Rosa Paz", null, "61.10", "DOC-1001"]);

    const missing = await failure(
      setDatasetAccess({ db }, ana, { workspaceId, datasetId: uuidv7(), rows: [], columns: [] }),
    );
    expect(missing.code).toBe("not_found");
  });

  it("cada cambio queda en la auditoría, con su antes y su después", async () => {
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: byBranch,
      rows: [],
      columns: [{ column: "costo", class: "hidden" }],
    });
    const extra = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "area",
      type: "text",
    });
    await deleteUserAttribute({ db }, ana, { workspaceId, attributeId: extra.id });
    const page = await listAudit(db, { workspaceId }, { limit: 200 });
    const actions = page.rows.map((row) => row.action);
    for (const action of [
      "data_access.attribute_created",
      "data_access.attribute_deleted",
      "data_access.grant_set",
      "data_access.policy_set",
    ]) {
      expect(actions).toContain(action);
    }
    const lastPolicy = page.rows.find((row) => row.action === "data_access.policy_set");
    expect(lastPolicy).toMatchObject({
      entityType: "dataset",
      entityId: byBranch,
      actorId: ana.userId,
      before: { rows: [expect.objectContaining({ column: "sucursal" })], columns: [] },
      after: { rows: [], columns: [{ column: "costo", class: "hidden" }] },
    });
    const firstGrant = page.rows.findLast((row) => row.action === "data_access.grant_set");
    expect(firstGrant).toMatchObject({
      entityType: "user_attribute",
      entityId: regionId,
      before: { key: "region", grant: { all: false, values: [] } },
      after: { key: "region", subject: { userId: ana.userId }, grant: { all: true } },
    });
  });
});

// ── Lo que sumó la revisión ────────────────────────────────────────────────────────────

describe("revisión: los rodeos que la batería no probaba", () => {
  const REGION: DatasetParameter = {
    name: "region",
    label: null,
    required: false,
    type: "text",
    default: null,
    validation: { minLength: null, maxLength: null },
  };

  /** Un dataset publicado sobre la conexión protegida, con parámetros y política por región. */
  async function governedDataset(name: string, query: string, parameters: DatasetParameter[]) {
    const created = await createDataset({ db }, ana, {
      workspaceId,
      connectionId: governed,
      name,
      query,
      definition: { parameters, columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: created.id,
      rows: [{ column: "region", attributeId: regionId }],
      columns: [{ column: "documento", class: "sensitive" }],
    });
    return created.id;
  }
  const withParams = (datasetId: string, params: Record<string, unknown>): QueryRunRequest => ({
    ...published(datasetId),
    params,
  });

  /**
   * La misma ejecución, pero por la ruta: lo que ella responde y lo que escribe en la salida
   * del servidor, que es otro registro distinto del que lleva el motor (`lines`).
   */
  async function throughRoute(actor: Actor, request: QueryRunRequest) {
    const written: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    try {
      const response = await handleApi(
        new Request("http://mixto.test/api", { method: "POST", body: "{}" }),
        "espacio",
        async () => Response.json(await run(actor, request)),
      );
      return { status: response.status, body: await response.text(), written: written.join("") };
    } finally {
      spy.mockRestore();
    }
  }

  it("un parámetro o un bloque opcional no ensanchan el alcance de nadie", async () => {
    const filtered = await governedDataset(
      "Ventas con filtro",
      `${SALES_SQL} [[ where "region" = {{region}} ]]`,
      [REGION],
    );
    // Sin valor el bloque no entra: cada quien recibe lo suyo.
    expect(await idsOf(beto, withParams(filtered, {}))).toEqual([1, 2]);
    expect(await idsOf(caro, withParams(filtered, {}))).toEqual([3, 4, 5, 6]);
    // Pedir la región de otra persona no trae sus filas.
    expect(await idsOf(beto, withParams(filtered, { region: "sur" }))).toEqual([]);
    expect(await idsOf(caro, withParams(filtered, { region: "norte" }))).toEqual([]);
    expect(await idsOf(dani, withParams(filtered, { region: "norte" }))).toEqual([]);
    // La propia, sí; y la sensible sigue vacía.
    const own = await run(beto, withParams(filtered, { region: "norte" }));
    expect(own.rows.map((row) => row[0])).toEqual([1, 2]);
    expect(JSON.stringify(own)).not.toContain("DOC-100");
    // Un valor que no es del tipo declarado no llega a la fuente.
    const wrong = await failure(run(beto, withParams(filtered, { region: 7 })));
    expect(wrong.details.reason).toBe("invalid_parameters");
    // Quien lo ve todo puede filtrar por cualquiera.
    expect(await idsOf(ana, withParams(filtered, { region: "sur" }))).toEqual([3, 4]);
  });

  it("una variable de contexto en la consulta tampoco: la política se aplica encima", async () => {
    // La consulta ya filtra por el correo de quien pide; nadie se llama así en las ventas.
    const mine = await governedDataset(
      "Mis ventas",
      `${SALES_SQL} where "vendedora" = {{user.email}}`,
      [],
    );
    for (const actor of [ana, beto, caro, dani]) {
      expect(await idsOf(actor, published(mine))).toEqual([]);
    }
    // La huella cambia con la persona: usa una variable de contexto, además del alcance.
    const hashes = (await runs()).slice(-4).map((row) => row.paramsHash);
    expect(new Set(hashes).size).toBe(4);
  });

  it("un error de la fuente provocado con un parámetro no le muestra el mensaje a quien no ve todo", async () => {
    // La consulta compara un texto con la sucursal, que es un número: la fuente la rechaza.
    const broken = await governedDataset(
      "Ventas mal comparadas",
      `${SALES_SQL} where "sucursal" = {{region}}`,
      [REGION],
    );
    const forBeto = toPublicError(await failure(run(beto, withParams(broken, { region: "sur" }))));
    expect(forBeto).toMatchObject({ code: "source_error", details: { errorClass: "syntax" } });
    expect(forBeto.details).not.toHaveProperty("sourceError");
    // El mensaje es el de la fuente de mentira, que recibe el texto y lo lee como la columna.
    expect(JSON.stringify(forBeto)).not.toContain("invalid input syntax");
    const forAna = toPublicError(await failure(run(ana, withParams(broken, { region: "sur" }))));
    expect(forAna.details).toMatchObject({
      sourceError: { sourceMessage: "invalid input syntax for type integer" },
    });
  });

  it("con qué tipo viajó un parámetro tampoco le llega a quien no ve todo, ni queda en el historial", async () => {
    // Revisión de la tarea 26 (ADR 0066): el aviso de tipos va con el mensaje de la fuente. Un
    // número comparado con una columna de texto: con su tipo en la marca, la fuente lo rechaza.
    const codigo: DatasetParameter = {
      name: "codigo",
      label: null,
      required: true,
      type: "number",
      default: null,
      validation: { min: null, max: null, integer: false },
    };
    const broken = await governedDataset(
      "Ventas comparadas con un número",
      `${SALES_SQL} where "vendedora" = {{codigo}}`,
      [codigo],
    );
    const forBeto = toPublicError(await failure(run(beto, withParams(broken, { codigo: 987654 }))));
    expect(forBeto).toMatchObject({ code: "source_error", details: { errorClass: "syntax" } });
    expect(forBeto.details).not.toHaveProperty("sourceError");
    expect(forBeto.details).not.toHaveProperty("typedParameters");
    // A quien ve toda la conexión sí, con el nombre y el tipo, nunca el valor.
    const forAna = toPublicError(await failure(run(ana, withParams(broken, { codigo: 987654 }))));
    expect(forAna.details).toMatchObject({
      typedParameters: [{ parameter: "codigo", type: "decimal" }],
    });
    expect(JSON.stringify(forAna)).not.toContain("987654");
    // El historial guarda las dos fallas, sin el aviso y sin el valor.
    const recorded = JSON.stringify((await runs()).slice(-2));
    expect(recorded).toContain("failed");
    expect(recorded).not.toContain("typedParameters");
    expect(recorded).not.toContain("987654");
  });

  it("el mensaje de la fuente de una consulta con política no queda en el historial ni en el registro", async () => {
    // El nombre de la tabla hace de valor de una fila ajena que la fuente repite en su mensaje.
    const broken = await governedDataset(
      "Ventas rotas con política",
      'select * from "tienda"."DOC-1001"',
      [],
    );
    await failure(run(beto, published(broken)));
    await failure(run(ana, published(broken)));
    // El SQL libre sobre una conexión con políticas, igual: lo corre quien ve todo, pero el
    // historial lo puede leer después otra persona.
    await failure(run(ana, adHoc(governed, 'select * from "tienda"."DOC-1002"')));
    const stored = (await runs()).filter((row) => row.status === "failed");
    expect(stored).toHaveLength(3);
    for (const row of stored) {
      expect(row).toMatchObject({ errorCode: "source_error", errorClass: "syntax" });
    }
    expect(JSON.stringify(stored)).not.toMatch(PROTECTED_VALUES);
    expect(lines.join("\n")).not.toMatch(PROTECTED_VALUES);
    // Lo que sí queda sirve para diagnosticar: la clase y el mensaje fijo del conector.
    expect(stored[0]?.error).toEqual({
      errorClass: "syntax",
      message: "The query names a table that does not exist",
    });
    // Por la ruta tampoco: Beto no lo lee en la respuesta y el servidor no lo escribe. Y el
    // error que sale del motor no lo lleva escondido en su causa, para quien lo anote después.
    const forBeto = await throughRoute(beto, published(broken));
    expect(forBeto.status).toBe(424);
    expect(forBeto.body).not.toMatch(PROTECTED_VALUES);
    expect(forBeto.written).toBe("");
    const forAna = await throughRoute(ana, published(broken));
    expect(forAna.body).toContain("relation tienda.DOC-1001 does not exist");
    expect(forAna.written).toBe("");
    for (const actor of [beto, ana]) {
      const thrown = await failure(run(actor, published(broken)));
      expect(thrown.cause).toBeUndefined();
    }

    // Sin política nada cambia: el mensaje de la fuente se guarda entero, como antes.
    const openBroken = await newDataset(
      "Abiertas rotas",
      open,
      'select * from "tienda"."DOC-1003"',
    );
    await failure(run(beto, published(openBroken)));
    await failure(run(beto, adHoc(open, 'select * from "tienda"."DOC-1004"')));
    const after = (await runs()).filter((row) => row.status === "failed").slice(-2);
    expect(after.map((row) => row.error)).toEqual([
      expect.objectContaining({ sourceMessage: "relation tienda.DOC-1003 does not exist" }),
      expect.objectContaining({ sourceMessage: "relation tienda.DOC-1004 does not exist" }),
    ]);
  });

  it("una falla interna al leer tampoco deja su mensaje en el registro si hay una política", async () => {
    // Un conector que falla al leer con un error propio, que repite un valor de una fila.
    const memory = createMemorySqlConnector([source]);
    type MemoryConfig = Parameters<typeof memory.open>[0];
    deps.registry.register({
      ...memory,
      manifest: { ...memory.manifest, id: "memory-broken" },
      async open(config: MemoryConfig, context: Parameters<typeof memory.open>[1]) {
        const session = await memory.open(config, context);
        return {
          ...session,
          execute: () => Promise.reject(new TypeError("cannot convert DOC-1001 to a number")),
        };
      },
    });
    const broken = await createConnection(roomy(deps), ana, {
      workspaceId,
      name: "Tienda que falla al leer",
      connectorId: "memory-broken",
      config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
    });
    const plain = await newDataset("Falla sin política", broken.id);

    // Sin política todo es como antes: el motor lanza el error tal cual (el conector envuelto
    // lo vuelve a armar y conserva su nombre), su registro lo lleva entero, y la ruta lo anota
    // entero y responde sin detalle.
    const raw = await run(beto, published(plain)).catch((thrown: unknown) => thrown);
    expect(isAppError(raw)).toBe(false);
    expect(raw).toMatchObject({ name: "TypeError" });
    expect(lines.join("\n")).toContain("cannot convert DOC-1001");
    const open = await throughRoute(beto, published(plain));
    expect(open.status).toBe(500);
    expect(open.body).not.toContain("DOC-1001");
    expect(open.written).toContain("api.failed");
    expect(open.written).toContain("cannot convert DOC-1001");

    lines.length = 0;
    const withPolicy = await newDataset("Falla con política", broken.id);
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: withPolicy,
      rows: [{ column: "region", attributeId: regionId }],
      columns: [],
    });
    // Con política, de ese error no sale el texto por ningún lado: ni en lo que el motor lanza,
    // ni en su registro, ni en el historial, ni en lo que la ruta responde o escribe.
    const thrown = await failure(run(beto, published(withPolicy)));
    expect(thrown).toMatchObject({ code: "internal", details: { runId: expect.any(String) } });
    expect(thrown.cause).toBeUndefined();
    expect(thrown.message).not.toMatch(PROTECTED_VALUES);
    const logged = lines.join("\n");
    expect(logged).toContain("query.run.failed");
    expect(logged).toContain("TypeError");
    expect(logged).toContain(String(thrown.details.runId));
    expect(logged).not.toMatch(PROTECTED_VALUES);
    const closed = await throughRoute(beto, published(withPolicy));
    expect(closed.status).toBe(500);
    expect(closed.body).not.toMatch(PROTECTED_VALUES);
    expect(closed.written).not.toMatch(PROTECTED_VALUES);
    expect(JSON.stringify(await runs())).not.toMatch(PROTECTED_VALUES);
  });

  it("borrar un grupo o perder el rol vale desde la consulta siguiente", async () => {
    expect(await idsOf(caro, published(byRegion))).toEqual([3, 4, 5, 6]);
    await db.delete(group).where(eq(group.workspaceId, workspaceId));
    expect(await idsOf(caro, published(byRegion))).toEqual([]);

    // Eva administra y recibe el comodín: ve la sensible mientras su rol tenga el permiso.
    for (const attributeId of [regionId, branchesId]) {
      await setAttributeGrant({ db }, ana, {
        workspaceId,
        attributeId,
        subject: { userId: eva.userId },
        grant: { all: true },
      });
    }
    const before = await run(eva, published(byBoth));
    expect(before.rows[0]?.at(-1)).toBe("DOC-1001");
    expect(await hasFullConnectionAccess(db, eva, { workspaceId, connectionId: governed })).toBe(
      true,
    );
    await db.update(member).set({ role: "editor" }).where(eq(member.userId, eva.userId));
    // Se pregunta con el actor viejo, el de la sesión: el motor lo vuelve a leer.
    const after = await run(eva, published(byBoth));
    expect(after.rows).toHaveLength(8);
    expect(JSON.stringify(after)).not.toMatch(PROTECTED_VALUES);
    expect((await failure(run(eva, adHoc(governed)))).details.reason).toBe(
      "data_access_restricted",
    );
  });
});
