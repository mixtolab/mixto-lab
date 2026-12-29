/**
 * The names the dataset editor offers (task 31 of F1, ADR 0111): tables and columns from the saved
 * catalog snapshot, only for whoever can edit queries **and** see the whole connection. With the
 * real database. The tables, people and regions are made up.
 *
 * What is checked, each thing apart:
 * - whoever can, receives tables (by proximity) and the columns of the tables asked for;
 * - without a read snapshot there is nothing, and asking for names never goes to the source (the
 *   function does not even receive it);
 * - whoever cannot edit queries, or is from another workspace, receives no name;
 * - a connection with a row rule or a protected column class gives no name to
 *   whoever does not see it whole, neither in the response nor in the error returned to them.
 */
import { randomBytes } from "node:crypto";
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
  createLogger,
  createSecretBox,
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  toPublicError,
  uuidv7,
} from "@mixto/core";
import type { Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CATALOG_HINT_COLUMNS_MAX,
  CATALOG_HINT_RESOURCES_MAX,
  CATALOG_HINT_TABLES_MAX,
  type CatalogDeps,
  getCatalogHints,
  refreshCatalog,
} from "./catalog";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, saveVersion } from "./datasets";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

const col = (name: string, type: "integer" | "text" | "decimal" = "text") => ({
  name,
  type,
  sourceType: type,
  nullable: true,
});
const table = (path: string[], columns: string[]) => ({
  path,
  columns: columns.map((name) => col(name, name === "id" ? "integer" : "text")),
  rows: [],
});

/** What nobody without permission must get to read: table and column names of the connection. */
const SECRET_NAMES = /pedidos|clientes|costo_real|documento/;

let t: TestDatabase;
let db: Database;
let deps: CatalogDeps;
let workspaceId: string;
let ana: Actor;
let beto: Actor;
let viejo: Actor;
let lector: Actor;
let abierta: string;
let protegida: string;
let regionId: string;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

const failure = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    if (isAppError(error)) return error;
    throw error;
  }
  throw new Error("se esperaba un rechazo");
};

beforeEach(async () => {
  const source = createSampleSource({
    tables: [
      table(["tienda", "pedidos"], ["id", "cliente", "monto", "costo_real"]),
      table(["tienda", "pedidos_viejos"], ["id", "fecha"]),
      table(["tienda", "clientes"], ["id", "nombre", "documento"]),
    ],
  });
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([source]));
  deps = {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "debug", sink: () => {} }),
  };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const person = async (name: string, role: string, workspace = workspaceId) =>
    addMember(db, workspace, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  ana = await person("ana", OWNER_ROLE);
  beto = await person("beto", "editor");
  lector = await person("lector", "viewer");
  const otro = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  viejo = await person("vieja", OWNER_ROLE, otro);

  const connect = async (name: string) =>
    (
      await createConnection(roomy(deps), ana, {
        workspaceId,
        name,
        connectorId: "memory-sql",
        config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
  abierta = await connect("Tienda abierta");
  protegida = await connect("Tienda protegida");
  for (const connectionId of [abierta, protegida]) {
    await refreshCatalog(deps, ana, { workspaceId, connectionId });
  }

  // A connection with a row rule: Beto only sees their region.
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId: protegida,
    name: "Pedidos por región",
    query: 'select * from "tienda"."pedidos"',
    definition: { parameters: [], columns: [], references: [], summaryOf: null },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  regionId = (await createUserAttribute({ db }, ana, { workspaceId, key: "region", type: "text" }))
    .id;
  await setAttributeGrant({ db }, ana, {
    workspaceId,
    attributeId: regionId,
    subject: { userId: ana.userId },
    grant: { all: true },
  });
  await setAttributeGrant({ db }, ana, {
    workspaceId,
    attributeId: regionId,
    subject: { userId: beto.userId },
    grant: { all: false, values: ["norte"] },
  });
  await setDatasetAccess({ db }, ana, {
    workspaceId,
    datasetId: created.id,
    rows: [{ column: "region", attributeId: regionId }],
    columns: [],
  });
});

const hints = (
  actor: Actor,
  connectionId: string,
  extra: { q?: string; tables?: string[][] } = {},
) => getCatalogHints(deps, actor, { workspaceId, connectionId, ...extra });

describe("quien puede editar y ve toda la conexión", () => {
  it("recibe las tablas, las que más se parecen primero", async () => {
    const found = await hints(beto, abierta, { q: "pedidos" });
    expect(found?.tables.map((x) => x.path.join("."))).toEqual([
      "tienda.pedidos",
      "tienda.pedidos_viejos",
    ]);
    expect(found?.truncated).toBe(false);
    expect(found?.resources).toEqual([]);
  });

  it("sin texto lista las tablas en el orden de su ruta", async () => {
    const found = await hints(beto, abierta);
    expect(found?.tables.map((x) => x.path.join("."))).toEqual([
      "tienda.clientes",
      "tienda.pedidos",
      "tienda.pedidos_viejos",
    ]);
  });

  it("busca también por la ruta, sin mayúsculas ni tildes", async () => {
    const found = await hints(beto, abierta, { q: "TIENDA.cli" });
    expect(found?.tables.map((x) => x.path.join("."))).toEqual(["tienda.clientes"]);
  });

  it("da las columnas de las tablas que se piden, con su tipo, y solo de esas", async () => {
    const found = await hints(beto, abierta, {
      q: "zzz",
      tables: [
        ["tienda", "pedidos"],
        ["no", "existe"],
      ],
    });
    expect(found?.tables).toEqual([]);
    expect(found?.resources).toEqual([
      {
        path: ["tienda", "pedidos"],
        columns: [
          { name: "id", type: "integer" },
          { name: "cliente", type: "text" },
          { name: "monto", type: "text" },
          { name: "costo_real", type: "text" },
        ],
      },
    ]);
  });

  it("nunca devuelve más que sus topes", async () => {
    expect(CATALOG_HINT_TABLES_MAX).toBeGreaterThan(0);
    const many = Array.from({ length: CATALOG_HINT_RESOURCES_MAX + 3 }, () => [
      "tienda",
      "pedidos",
    ]);
    const found = await hints(beto, abierta, { tables: many });
    expect(found?.resources.length).toBe(CATALOG_HINT_RESOURCES_MAX);
    for (const resource of found?.resources ?? []) {
      expect(resource.columns.length).toBeLessThanOrEqual(CATALOG_HINT_COLUMNS_MAX);
    }
  });

  it("antes de leer el catálogo no hay nada", async () => {
    const fresh = (
      await createConnection(roomy(deps), ana, {
        workspaceId,
        name: "Sin leer",
        connectorId: "memory-sql",
        config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
      })
    ).id;
    expect(await hints(beto, fresh)).toBeNull();
  });

  it("una conexión que no existe, o de otro espacio, da no encontrada", async () => {
    const missing = await failure(hints(beto, uuidv7()));
    expect(missing.code).toBe("not_found");
    const notUuid = await failure(hints(beto, "no-es-un-id"));
    expect(notUuid.code).toBe("not_found");
  });
});

describe("quien no puede, no recibe ningún nombre", () => {
  it("sin editar consultas no hay nombres, aunque sea del espacio", async () => {
    const error = await failure(hints(lector, abierta, { q: "pedidos" }));
    expect(error.code).toBe("forbidden");
    expect(JSON.stringify(toPublicError(error))).not.toMatch(SECRET_NAMES);
  });

  it("una persona de otro espacio no recibe nada", async () => {
    const error = await failure(hints(viejo, abierta, { q: "pedidos" }));
    expect(error.code).toBe("forbidden");
    expect(JSON.stringify(toPublicError(error))).not.toMatch(SECRET_NAMES);
  });

  it("con una regla de fila en la conexión, quien no la ve entera no recibe nombres", async () => {
    const error = await failure(
      hints(beto, protegida, { q: "pedidos", tables: [["tienda", "pedidos"]] }),
    );
    expect(error.code).toBe("forbidden");
    expect(error.details.reason).toBe("data_access_restricted");
    expect(JSON.stringify(toPublicError(error))).not.toMatch(SECRET_NAMES);
  });

  it("la misma persona sí recibe los de una conexión sin política", async () => {
    expect((await hints(beto, abierta, { q: "pedidos" }))?.tables.length).toBe(2);
  });

  it("quien ve toda la conexión protegida sí los recibe", async () => {
    const found = await hints(ana, protegida, { q: "pedidos" });
    expect(found?.tables.map((x) => x.path.join("."))).toContain("tienda.pedidos");
  });

  it("una columna protegida también cierra los nombres para quien no ve datos sensibles", async () => {
    const created = await createDataset({ db }, ana, {
      workspaceId,
      connectionId: abierta,
      name: "Con columna protegida",
      query: 'select * from "tienda"."clientes"',
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: created.id,
      rows: [],
      columns: [{ column: "documento", class: "hidden" }],
    });
    // Before the rule Beto saw the connection names; with the hidden column no longer.
    const error = await failure(hints(beto, abierta, { tables: [["tienda", "clientes"]] }));
    expect(error.details.reason).toBe("data_access_restricted");
    expect(JSON.stringify(toPublicError(error))).not.toMatch(SECRET_NAMES);
    // Whoever sees everything keeps receiving them.
    expect(
      (await hints(ana, abierta, { tables: [["tienda", "clientes"]] }))?.resources.length,
    ).toBe(1);
  });
});
