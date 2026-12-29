/**
 * The catalog of a connection (task 7 of F1): reading it through the connector, saving its snapshot
 * and exploring it. The sources, tables and keys are made up.
 *
 * The task's condition is the thousand-table test (below): a source with a thousand tables is read
 * once and then explored and searched without going back to it.
 */
import { randomBytes } from "node:crypto";
import {
  type Catalog,
  type CatalogResource,
  createConnectorRegistry,
  defineConnector,
  SourceError,
} from "@mixto/connectors";
import {
  createLeakyConnector,
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  LEAKY_FIELDS,
  LEAKY_MANIFEST,
  leaksIn,
  type MemoryTable,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
} from "@mixto/connectors/testing";
import {
  type Actor,
  CATALOG_NAME_MAX_LENGTH,
  createLogger,
  createSecretBox,
  isAppError,
  type Logger,
  OWNER_ROLE,
  secretKeyringFrom,
  toPublicError,
  uuidv7,
} from "@mixto/core";
import {
  catalogSnapshot,
  closeDatabase,
  connection,
  createDatabase,
  type Database,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CatalogDeps,
  clip,
  getCatalog,
  getCatalogResource,
  refreshCatalog,
  snapshotFromCatalog,
} from "./catalog";
import { createConnection, deleteConnection } from "./connections";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

let t: TestDatabase;
let db: Database;
let lines: string[];
let logger: Logger;
let deps: CatalogDeps;
let workspaceId: string;
let owner: Actor;
let editor: Actor;
/** The tables of this test's source: they can be changed between one read and another. */
let tables: MemoryTable[];

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

/** A made-up table with some columns. */
function table(path: string[], columns: string[] = ["id", "valor"], extra = {}): MemoryTable {
  return {
    path,
    columns: columns.map((name) => ({
      name,
      type: name === "id" ? "integer" : "text",
      sourceType: name === "id" ? "int4" : "varchar",
      nullable: name !== "id",
    })),
    rows: [],
    ...extra,
  };
}

/** A catalog of a thousand tables spread over ten schemas, each with eight columns. */
function thousandTables(): MemoryTable[] {
  return Array.from({ length: 1000 }, (_, i) =>
    table(
      [`esquema_${String(i % 10).padStart(2, "0")}`, `tabla_${String(i).padStart(4, "0")}`],
      ["id", "nombre", "monto", "fecha", "estado", "region", "nota", "creada"],
    ),
  );
}

beforeEach(async () => {
  lines = [];
  logger = createLogger({ level: "debug", sink: (line) => lines.push(line) });
  tables = [
    table(["tienda", "pedidos"], ["id", "cliente", "monto"], { description: "Lo que se vendió" }),
    table(["tienda", "clientes"], ["id", "nombre", "región"]),
  ];
  const source = createSampleSource({ tables });
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([source]));
  registry.register(createLeakyConnector());
  const network = createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network;
  deps = { db, box, registry, network, logger };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const ana = await insertUser(db, `ana-${uuidv7()}@ejemplo.test`, "Ana");
  const beto = await insertUser(db, `beto-${uuidv7()}@ejemplo.test`, "Beto");
  owner = await addMember(db, workspaceId, ana.id, OWNER_ROLE);
  editor = await addMember(db, workspaceId, beto.id, "editor");
});

const failsWith = (code: string, reason?: string) => (e: unknown) =>
  isAppError(e) && e.code === code && (reason === undefined || e.details.reason === reason);

async function connect(name = "Tienda de prueba", user = "lectora"): Promise<string> {
  const created = await createConnection(roomy(deps), owner, {
    workspaceId,
    name,
    connectorId: "memory-sql",
    config: { host: SAMPLE_HOST, user, password: SAMPLE_PASSWORD },
  });
  return created.id;
}

const target = (connectionId: string) => ({ workspaceId, connectionId });
const paths = (page: { resources: { path: string[] }[] }) =>
  page.resources.map((r) => r.path.join("."));

describe("leer el catálogo y guardar su foto", () => {
  it("lee la fuente por su conector y guarda una foto con su versión de esquema", async () => {
    const connectionId = await connect();
    const summary = await refreshCatalog(deps, owner, target(connectionId));
    expect(summary).toMatchObject({
      connectionId,
      connectorId: "memory-sql",
      resourceCount: 2,
      truncated: false,
    });
    expect(summary.readAt).toBeInstanceOf(Date);

    const [row] = await db
      .select()
      .from(catalogSnapshot)
      .where(eq(catalogSnapshot.connectionId, connectionId));
    expect(row).toMatchObject({ workspaceId, resourceCount: 2, truncated: false });
    expect(row?.content).toMatchObject({ schemaVersion: 1, truncated: false });
    expect(row?.readBy).toBe(owner.userId);
  });

  it("antes de leerlo no hay foto, y pedirla nunca va a la fuente", async () => {
    const connectionId = await connect();
    expect(await getCatalog(deps, owner, target(connectionId))).toBeNull();
    const rows = await db
      .select()
      .from(catalogSnapshot)
      .where(eq(catalogSnapshot.connectionId, connectionId));
    expect(rows).toEqual([]);
  });

  it("explorar usa solo la foto: sin sesión abierta en la fuente", async () => {
    const connectionId = await connect();
    await refreshCatalog(deps, owner, target(connectionId));
    // A database without installed connectors cannot open any session, and still it is explored.
    const sinConectores = { db, box, registry: createConnectorRegistry() };
    const page = await getCatalog(sinConectores, owner, { ...target(connectionId), q: "pedidos" });
    expect(paths(page ?? { resources: [] })).toEqual(["tienda.pedidos"]);
  });

  it("leer otra vez reemplaza la foto y lo explorado se pone al día", async () => {
    const connectionId = await connect();
    await refreshCatalog(deps, owner, target(connectionId));
    expect((await getCatalog(deps, owner, target(connectionId)))?.total).toBe(2);

    tables.push(table(["tienda", "devoluciones"]));
    tables.shift();
    const again = await refreshCatalog(deps, owner, target(connectionId));
    expect(again.resourceCount).toBe(2);
    const page = await getCatalog(deps, owner, target(connectionId));
    expect(paths(page ?? { resources: [] })).toEqual(["tienda.clientes", "tienda.devoluciones"]);
    const rows = await db.select().from(catalogSnapshot);
    expect(rows.filter((row) => row.connectionId === connectionId)).toHaveLength(1);
  });

  it("dos lecturas seguidas no dejan una foto vieja en la memoria", async () => {
    const connectionId = await connect();
    for (let i = 0; i < 4; i += 1) {
      tables.push(table(["tienda", `nueva_${i}`]));
      await refreshCatalog(deps, owner, target(connectionId));
      const page = await getCatalog(deps, owner, { ...target(connectionId), q: `nueva_${i}` });
      expect(page?.total).toBe(1);
    }
  });

  it("con el reloj fijo, dos lecturas con catálogos distintos dejan ver la segunda", async () => {
    const connectionId = await connect();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      await refreshCatalog(deps, owner, target(connectionId));
      const first = await getCatalog(deps, owner, { ...target(connectionId), q: "tienda" });
      expect(first?.total).toBe(2);
      tables.push(table(["tienda", "garantias"]));
      await refreshCatalog(deps, owner, target(connectionId));
      const second = await getCatalog(deps, owner, { ...target(connectionId), q: "tienda" });
      expect(second?.total).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("el mismo número de transacción y la misma hora, con otro catálogo, dejan ver el segundo", async () => {
    // What a restore of the database leaves: Postgres gives again a transaction number (`xmin`) it
    // had already given, and if the time also matches, the row of a different catalog is left with
    // the same `xmin` and the same `read_at` as the one the app has in memory. Restoring a backup
    // does not fit in a test, so here the clash is built with two writes of the row within a single
    // transaction: same `xmin`, same time, other content. With the version made of `xmin` and the
    // time, the app kept serving the first.
    const connectionId = await connect();
    const contentNow = async () => {
      const [row] = await db
        .select({ content: catalogSnapshot.content })
        .from(catalogSnapshot)
        .where(eq(catalogSnapshot.connectionId, connectionId));
      return JSON.stringify(row?.content);
    };
    await refreshCatalog(deps, owner, target(connectionId));
    const two = await contentNow();
    tables.push(table(["tienda", "garantias"]));
    await refreshCatalog(deps, owner, target(connectionId));
    const three = await contentNow();

    // A single connection, so the app reads go inside the transaction.
    const one = createDatabase(t.url, { poolMax: 1 });
    try {
      const write = (content: string, count: number) =>
        one.execute(sql`
          update catalog_snapshot
          set content = ${content}::jsonb, resource_count = ${count}, read_at = '2026-01-01T00:00:00Z'
          where connection_id = ${connectionId}`);
      const marks = async () => {
        const result = await one.execute(sql`
          select xmin::text as xmin, read_at::text as "readAt"
          from catalog_snapshot where connection_id = ${connectionId}`);
        return result.rows[0];
      };
      await one.execute(sql`begin`);
      await write(two, 2);
      const first = await marks();
      expect((await getCatalog({ db: one }, owner, target(connectionId)))?.total).toBe(2);
      await write(three, 3);
      // Without this the test would show nothing: the second row matches the first in the old part.
      expect(await marks()).toEqual(first);
      const page = await getCatalog({ db: one }, owner, target(connectionId));
      expect(page?.total).toBe(3);
      expect(page?.resourceCount).toBe(3);
      await one.execute(sql`rollback`);
    } finally {
      await closeDatabase(one);
    }
  });

  it("con un tope de recursos la foto queda marcada como cortada", async () => {
    tables.push(...Array.from({ length: 10 }, (_, i) => table(["tienda", `extra_${i}`])));
    const connectionId = await connect();
    const summary = await refreshCatalog({ ...deps, maxResources: 5 }, owner, target(connectionId));
    expect(summary).toMatchObject({ resourceCount: 5, truncated: true });
    expect((await getCatalog(deps, owner, target(connectionId)))?.truncated).toBe(true);
  });

  it("una lectura cancelada no deja foto", async () => {
    const connectionId = await connect();
    const stop = new AbortController();
    stop.abort();
    await expect(
      refreshCatalog(deps, owner, { ...target(connectionId), signal: stop.signal }),
    ).rejects.toSatisfy(failsWith("conflict", "cancelled"));
    expect(await getCatalog(deps, owner, target(connectionId))).toBeNull();
  });

  it("si la fuente rechaza la credencial, el error es de la fuente y no queda foto", async () => {
    const connectionId = await connect("Sin permiso", "sin-permiso");
    await expect(refreshCatalog(deps, owner, target(connectionId))).rejects.toSatisfy(
      (e: unknown) => e instanceof SourceError,
    );
    expect(await getCatalog(deps, owner, target(connectionId))).toBeNull();
  });

  it("si lo anterior ya estaba guardado y la lectura falla, la foto anterior sigue", async () => {
    const connectionId = await connect();
    await refreshCatalog(deps, owner, target(connectionId));
    const failing = createConnectorRegistry();
    failing.register(
      defineConnector({
        manifest: { ...LEAKY_MANIFEST, id: "memory-sql", capabilities: ["catalog"] },
        async test() {
          throw new Error("no se prueba aquí");
        },
        async open() {
          return {
            async execute() {
              throw new Error("no se usa");
            },
            async introspect(): Promise<Catalog> {
              throw new SourceError("unavailable", "The source is down");
            },
            async close() {},
          };
        },
        upgrades: {},
      }),
    );
    await expect(
      refreshCatalog({ ...deps, registry: failing }, owner, target(connectionId)),
    ).rejects.toBeDefined();
    expect((await getCatalog(deps, owner, target(connectionId)))?.total).toBe(2);
  });

  it("un conector que no sabe listar sus recursos responde no_catalog", async () => {
    const created = await createConnection(roomy(deps), owner, {
      workspaceId,
      name: "Sin catálogo",
      connectorId: "leaky",
      config: { host: "fuente.ejemplo.test", user: "lectora", password: "clave-de-prueba-1" },
    });
    await expect(refreshCatalog(deps, owner, target(created.id))).rejects.toSatisfy(
      failsWith("validation_failed", "no_catalog"),
    );
  });

  it("la foto se va con su conexión", async () => {
    const connectionId = await connect();
    await refreshCatalog(deps, owner, target(connectionId));
    await deleteConnection(deps, owner, target(connectionId));
    const rows = await db
      .select()
      .from(catalogSnapshot)
      .where(eq(catalogSnapshot.connectionId, connectionId));
    expect(rows).toEqual([]);
    await expect(getCatalog(deps, owner, target(connectionId))).rejects.toSatisfy(
      failsWith("not_found"),
    );
  });
});

describe("una conexión que se está quitando (ADR 0056)", () => {
  it("no muestra la última foto, ni un recurso de ella, ni se vuelve a leer", async () => {
    const connectionId = await connect();
    await refreshCatalog(deps, owner, target(connectionId));
    expect(await getCatalog(deps, owner, target(connectionId))).not.toBeNull();
    // The snapshot is still saved, but the connection no longer exists for anyone.
    await db
      .update(connection)
      .set({ deletingAt: new Date(), deletingBy: owner.userId })
      .where(eq(connection.id, connectionId));
    expect(
      (
        await db
          .select()
          .from(catalogSnapshot)
          .where(eq(catalogSnapshot.connectionId, connectionId))
      ).length,
    ).toBe(1);
    await expect(getCatalog(deps, owner, target(connectionId))).rejects.toSatisfy(
      failsWith("not_found"),
    );
    await expect(
      getCatalogResource(deps, owner, { ...target(connectionId), path: ["tienda", "pedidos"] }),
    ).rejects.toSatisfy(failsWith("not_found"));
    await expect(refreshCatalog(deps, owner, target(connectionId))).rejects.toSatisfy(
      failsWith("not_found"),
    );
  });
});

describe("una fuente que no responde, y nombres que la base no acepta", () => {
  /** A made-up connector that counts sessions and closes, and hangs where asked. */
  function stubbornRegistry(options: {
    capabilities?: "catalog"[];
    hang?: "open" | "introspect";
    catalog?: Catalog;
  }) {
    const counts = { opens: 0, closes: 0 };
    const never = () => new Promise<never>(() => {});
    const registry = createConnectorRegistry();
    registry.register(
      defineConnector({
        manifest: {
          ...LEAKY_MANIFEST,
          id: "terca",
          capabilities: options.capabilities ?? ["catalog"],
        },
        async test() {
          throw new Error("no se prueba aquí");
        },
        async open() {
          counts.opens += 1;
          if (options.hang === "open") await never();
          return {
            async execute() {
              throw new Error("no se usa");
            },
            // It does not look at the signal: that way it is checked that the deadline does not
            // depend on the connector.
            async introspect(): Promise<Catalog> {
              if (options.hang === "introspect") await never();
              return options.catalog ?? { resources: [], truncated: false };
            },
            async close() {
              counts.closes += 1;
            },
          };
        },
        upgrades: {},
      }),
    );
    return { registry, counts };
  }

  async function connectTo(registry: ReturnType<typeof createConnectorRegistry>) {
    const created = await createConnection(roomy({ ...deps, registry }), owner, {
      workspaceId,
      name: `Terca ${uuidv7()}`,
      connectorId: "terca",
      config: { host: "fuente.ejemplo.test", user: "lectora", password: "clave-de-prueba-1" },
    });
    return created.id;
  }

  it("si el catálogo no llega, el plazo lo corta, la sesión se cierra de inmediato y no queda foto", async () => {
    const { registry, counts } = stubbornRegistry({ hang: "introspect" });
    const connectionId = await connectTo(registry);
    const error = await refreshCatalog({ ...deps, registry, timeoutMs: 50 }, owner, {
      ...target(connectionId),
    }).catch((caught: unknown) => caught);
    expect(error).toSatisfy(failsWith("source_error"));
    expect(toPublicError(error)).toMatchObject({
      message: expect.stringContaining("catalog"),
      details: { errorClass: "timeout" },
    });
    // The session is not left open waiting for a connector that does not answer.
    expect(counts.closes).toBe(1);
    expect(await getCatalog(deps, owner, target(connectionId))).toBeNull();
  });

  it("si el conector no usa la cuenta y dice qué hacer, la respuesta lo trae", async () => {
    const help = {
      text: { es: "Crea una cuenta que solo lea.", en: "Create a read-only account." },
      code: "create user lectora;",
    };
    const refusing = createConnectorRegistry();
    refusing.register(
      defineConnector({
        manifest: { ...LEAKY_MANIFEST, id: "terca", capabilities: ["catalog"] },
        async test() {
          throw new Error("no se prueba aquí");
        },
        async open(): Promise<never> {
          throw new SourceError("permission", "The account can write", { help });
        },
        upgrades: {},
      }),
    );
    const connectionId = await connectTo(refusing);
    const error = await refreshCatalog(
      { ...deps, registry: refusing },
      owner,
      target(connectionId),
    ).catch((caught: unknown) => caught);
    expect(toPublicError(error)).toMatchObject({
      code: "source_error",
      details: { errorClass: "permission", help },
    });
    expect(await getCatalog(deps, owner, target(connectionId))).toBeNull();
  });

  it("si la sesión no llega a abrirse, el plazo también corta", async () => {
    const { registry } = stubbornRegistry({ hang: "open" });
    const connectionId = await connectTo(registry);
    await expect(
      refreshCatalog({ ...deps, registry, timeoutMs: 50 }, owner, target(connectionId)),
    ).rejects.toSatisfy(failsWith("source_error"));
  });

  it("un conector sin catálogo se rechaza sin abrir una sesión en la fuente", async () => {
    const { registry, counts } = stubbornRegistry({ capabilities: [] });
    const connectionId = await connectTo(registry);
    await expect(
      refreshCatalog({ ...deps, registry }, owner, target(connectionId)),
    ).rejects.toSatisfy(failsWith("validation_failed", "no_catalog"));
    expect(counts.opens).toBe(0);
  });

  it("un nombre con el carácter nulo o cortado en medio de un emoji se guarda igual", async () => {
    const emoji = `${"x".repeat(CATALOG_NAME_MAX_LENGTH - 1)}😀z`;
    const { registry } = stubbornRegistry({
      catalog: {
        resources: [
          { path: ["hojas", "a\u0000b"], kind: "table", description: "con \u0000 nulo" },
          { path: ["hojas", emoji], kind: "table", columns: [{ name: "\ud800", type: "text" }] },
        ],
        truncated: false,
      },
    });
    const connectionId = await connectTo(registry);
    const summary = await refreshCatalog({ ...deps, registry }, owner, target(connectionId));
    expect(summary).toMatchObject({ resourceCount: 2, truncated: false });
    const page = await getCatalog(deps, owner, target(connectionId));
    expect(page?.resources.map((r) => r.path[1])).toEqual([
      "a�b",
      "x".repeat(CATALOG_NAME_MAX_LENGTH - 1),
    ]);
  });

  it("dos recursos que quedan con la misma ruta: se guarda uno y la foto se marca cortada", async () => {
    const long = "x".repeat(CATALOG_NAME_MAX_LENGTH);
    const { registry } = stubbornRegistry({
      catalog: {
        resources: [
          { path: ["a", `${long}uno`], kind: "table" },
          { path: ["a", `${long}dos`], kind: "table" },
          { path: ["a", "otra"], kind: "view" },
        ],
        truncated: false,
      },
    });
    const connectionId = await connectTo(registry);
    const summary = await refreshCatalog({ ...deps, registry }, owner, target(connectionId));
    expect(summary).toMatchObject({ resourceCount: 2, truncated: true });
    const page = await getCatalog(deps, owner, target(connectionId));
    expect(page?.resources.map((r) => r.path[1])).toEqual(["otra", long]);
  });
});

describe("explorar la foto", () => {
  it("busca por nombre, por columna y por comentario, y pagina", async () => {
    const connectionId = await connect();
    await refreshCatalog(deps, owner, target(connectionId));
    const base = target(connectionId);

    expect(paths((await getCatalog(deps, owner, base)) ?? { resources: [] })).toEqual([
      "tienda.clientes",
      "tienda.pedidos",
    ]);
    const byColumn = await getCatalog(deps, owner, { ...base, q: "region" });
    expect(byColumn?.resources[0]).toMatchObject({
      path: ["tienda", "clientes"],
      matchedColumns: ["región"],
      columnCount: 3,
    });
    expect(
      paths((await getCatalog(deps, owner, { ...base, q: "se vendio" })) ?? { resources: [] }),
    ).toEqual(["tienda.pedidos"]);
    const second = await getCatalog(deps, owner, { ...base, offset: 1, limit: 1 });
    expect(second).toMatchObject({ total: 2, offset: 1, limit: 1 });
    expect(paths(second ?? { resources: [] })).toEqual(["tienda.pedidos"]);
  });

  it("la lista no trae las columnas: se piden de a un recurso", async () => {
    const connectionId = await connect();
    await refreshCatalog(deps, owner, target(connectionId));
    const page = await getCatalog(deps, owner, target(connectionId));
    for (const item of page?.resources ?? []) expect(item).not.toHaveProperty("columns");

    const { resource, summary } = await getCatalogResource(deps, owner, {
      ...target(connectionId),
      path: ["tienda", "pedidos"],
    });
    expect(summary.resourceCount).toBe(2);
    expect(resource).toMatchObject({
      path: ["tienda", "pedidos"],
      kind: "table",
      description: "Lo que se vendió",
      columnCount: 3,
    });
    expect(resource.columns).toEqual([
      { name: "id", type: "integer", sourceType: "int4", nullable: false },
      { name: "cliente", type: "text", sourceType: "varchar", nullable: true },
      { name: "monto", type: "text", sourceType: "varchar", nullable: true },
    ]);
  });

  it("un recurso que la foto no tiene es not_found", async () => {
    const connectionId = await connect();
    await refreshCatalog(deps, owner, target(connectionId));
    await expect(
      getCatalogResource(deps, owner, { ...target(connectionId), path: ["tienda", "nada"] }),
    ).rejects.toSatisfy(failsWith("not_found", "no_such_resource"));
    // Without a snapshot there is no resource either.
    const other = await connect("Otra");
    await expect(
      getCatalogResource(deps, owner, { ...target(other), path: ["tienda", "pedidos"] }),
    ).rejects.toSatisfy(failsWith("not_found", "no_such_resource"));
  });

  it("una conexión que no existe, o de otro espacio, es not_found", async () => {
    const connectionId = await connect();
    await refreshCatalog(deps, owner, target(connectionId));
    const otherWorkspace = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const eva = await insertUser(db, `eva-${uuidv7()}@ejemplo.test`, "Eva");
    const outsider = await addMember(db, otherWorkspace, eva.id, OWNER_ROLE);
    const foreign = { workspaceId: otherWorkspace, connectionId };
    await expect(getCatalog(deps, outsider, foreign)).rejects.toSatisfy(failsWith("not_found"));
    await expect(refreshCatalog(deps, outsider, foreign)).rejects.toSatisfy(failsWith("not_found"));
    await expect(
      getCatalogResource(deps, outsider, { ...foreign, path: ["tienda", "pedidos"] }),
    ).rejects.toSatisfy(failsWith("not_found"));
    await expect(getCatalog(deps, owner, target("no-es-un-id"))).rejects.toSatisfy(
      failsWith("not_found"),
    );
    await expect(getCatalog(deps, owner, target(uuidv7()))).rejects.toSatisfy(
      failsWith("not_found"),
    );
  });
});

describe("permisos", () => {
  it("solo quien administra conexiones lee, explora o refresca", async () => {
    const connectionId = await connect();
    await refreshCatalog(deps, owner, target(connectionId));
    const forbidden = failsWith("forbidden");
    await expect(getCatalog(deps, editor, target(connectionId))).rejects.toSatisfy(forbidden);
    await expect(refreshCatalog(deps, editor, target(connectionId))).rejects.toSatisfy(forbidden);
    await expect(
      getCatalogResource(deps, editor, { ...target(connectionId), path: ["tienda", "pedidos"] }),
    ).rejects.toSatisfy(forbidden);
  });
});

describe("una fuente con mil tablas", () => {
  it("se lee una vez y después se explora y se busca con fluidez, sin volver a la fuente", async () => {
    tables.length = 0;
    tables.push(...thousandTables());
    const connectionId = await connect("Mil tablas");

    const read = await refreshCatalog(deps, owner, target(connectionId));
    expect(read).toMatchObject({ resourceCount: 1000, truncated: false });

    // From here on the source is not touched: without connectors there is nothing to open a session
    // with.
    const offline = { db, box, registry: createConnectorRegistry() };
    const base = target(connectionId);

    const first = await getCatalog(offline, owner, base);
    expect(first).toMatchObject({ total: 1000, matched: 1000, limit: 50 });
    expect(first?.resources).toHaveLength(50);
    expect(first?.groups).toHaveLength(10);

    // Searching: by name, by column and by several words.
    const named = await getCatalog(offline, owner, { ...base, q: "tabla_0420" });
    expect(paths(named ?? { resources: [] })).toEqual(["esquema_00.tabla_0420"]);
    const byColumn = await getCatalog(offline, owner, { ...base, q: "region" });
    expect(byColumn?.matched).toBe(1000);
    const both = await getCatalog(offline, owner, { ...base, q: "tabla_09 esquema_07" });
    expect(both?.matched).toBe(10);
    const none = await getCatalog(offline, owner, { ...base, q: "no existe esta tabla" });
    expect(none?.matched).toBe(0);

    // A group, walked by pages to the end, without repeating or losing any.
    const seen = new Set<string>();
    for (let offset = 0; ; offset += 40) {
      const page = await getCatalog(offline, owner, {
        ...base,
        group: "esquema_03",
        offset,
        limit: 40,
      });
      for (const name of paths(page ?? { resources: [] })) seen.add(name);
      if (!page || offset + 40 >= page.total) break;
    }
    expect(seen.size).toBe(100);

    // And the columns of a table, on opening it.
    const opened = await getCatalogResource(offline, owner, {
      ...base,
      path: ["esquema_05", "tabla_0005"],
    });
    expect(opened.resource.columns).toHaveLength(8);

    // After the first, each search starts from the already built snapshot: it has to be quick.
    const started = performance.now();
    for (let i = 0; i < 20; i += 1) {
      await getCatalog(offline, owner, { ...base, q: `tabla_0${i}` });
    }
    expect((performance.now() - started) / 20).toBeLessThan(50);
  });
});

describe("de lo que entrega el conector a lo que se guarda", () => {
  const resource = (over: Partial<CatalogResource> = {}): CatalogResource => ({
    path: ["a", "b"],
    kind: "table",
    ...over,
  });

  it("completa lo que el conector no dijo", () => {
    const snapshot = snapshotFromCatalog({ resources: [resource()], truncated: false }, 100);
    expect(snapshot.resources).toEqual([
      {
        path: ["a", "b"],
        kind: "table",
        description: null,
        rowCount: null,
        columnCount: 0,
        columns: [],
      },
    ]);
  });

  it("corta los nombres largos y descarta lo que no tiene ruta", () => {
    const long = "x".repeat(CATALOG_NAME_MAX_LENGTH + 50);
    const snapshot = snapshotFromCatalog(
      {
        resources: [
          resource({ path: ["a", long] }),
          resource({ path: [] }),
          resource({ columns: [{ name: long, type: "text" }] }),
        ],
        truncated: false,
      },
      100,
    );
    expect(snapshot.resources).toHaveLength(2);
    expect(snapshot.resources[0]?.path[1]).toHaveLength(CATALOG_NAME_MAX_LENGTH);
    expect(snapshot.resources[1]?.columns[0]?.name).toHaveLength(CATALOG_NAME_MAX_LENGTH);
  });

  it("un recuento de filas que no sirve queda vacío, y uno negativo se lleva a cero", () => {
    const snapshot = snapshotFromCatalog(
      {
        resources: [
          resource({ path: ["a", "1"], rowCount: Number.NaN }),
          resource({ path: ["a", "2"], rowCount: -3 }),
          resource({ path: ["a", "3"], rowCount: 12 }),
        ],
        truncated: false,
      },
      100,
    );
    expect(snapshot.resources.map((r) => r.rowCount)).toEqual([null, 0, 12]);
  });

  it("si el conector entrega más de lo pedido, se corta y se marca", () => {
    const many = Array.from({ length: 8 }, (_, i) => resource({ path: ["a", `t${i}`] }));
    const snapshot = snapshotFromCatalog({ resources: many, truncated: false }, 5);
    expect(snapshot.resources).toHaveLength(5);
    expect(snapshot.truncated).toBe(true);
  });

  it("deja las columnas con duplicados y cuenta las de verdad", () => {
    const snapshot = snapshotFromCatalog(
      {
        resources: [
          resource({
            columns: [
              { name: "a", type: "text" },
              { name: "a", type: "integer", sourceType: "int", nullable: false },
            ],
          }),
        ],
        truncated: false,
      },
      100,
    );
    expect(snapshot.resources[0]).toMatchObject({ columnCount: 2 });
    expect(snapshot.resources[0]?.columns[1]).toEqual({
      name: "a",
      type: "integer",
      sourceType: "int",
      nullable: false,
    });
  });
});

describe("prueba del secreto filtrado", () => {
  const PASSWORD = `Cl@ve "rara" 'con' /barras\\ y +más&=?#`;
  const API_KEY = "llave-api-inventada-0a1b2c3d";
  const SECRETS = [PASSWORD, API_KEY];

  /** A connector that declares a catalog and repeats its secrets in the error and in the log. */
  function leakyCatalogRegistry() {
    const registry = createConnectorRegistry();
    registry.register(
      defineConnector({
        manifest: {
          ...LEAKY_MANIFEST,
          id: "leaky-catalog",
          capabilities: ["catalog"],
          config: { fields: LEAKY_FIELDS },
        },
        async test() {
          throw new Error("no se prueba aquí");
        },
        async open(config, context) {
          context.log.warn(`opening with ${config.password} and ${config.apiKey}`);
          return {
            async execute() {
              throw new Error("no se usa");
            },
            async introspect(): Promise<Catalog> {
              throw new SourceError("unavailable", `Cannot list ${config.password}`, {
                sourceMessage: `key ${config.apiKey} rejected for ${config.password}`,
              });
            },
            async close() {},
          };
        },
        upgrades: {},
      }),
    );
    return registry;
  }

  it("ningún secreto sale por lo que devuelve, lanza o escribe la lectura del catálogo", async () => {
    const registry = leakyCatalogRegistry();
    const wired = { ...deps, registry };
    const created = await createConnection(roomy(wired), owner, {
      workspaceId,
      name: "Filtra catálogo",
      connectorId: "leaky-catalog",
      config: { host: "fuente.ejemplo.test", user: "lectora", password: PASSWORD, apiKey: API_KEY },
    });
    let error: unknown;
    try {
      await refreshCatalog(wired, owner, target(created.id));
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(SourceError);
    expect(leaksIn([error, toPublicError(error)], SECRETS)).toEqual([]);
    expect(lines.length).toBeGreaterThan(0);
    expect(leaksIn(lines, SECRETS)).toEqual([]);
    // And what was saved is no snapshot, so there is nothing to leak either.
    expect(leaksIn(await db.select().from(catalogSnapshot), SECRETS)).toEqual([]);
  });
});

describe("clip: recortar antes de limpiar", () => {
  const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
  // What it did before: clean the whole text and only then cut.
  const before = (text: string, max: number): string => {
    const clean = text.replaceAll("\u0000", "�").replace(LONE, "�");
    if (clean.length <= max) return clean;
    const cut = clean.slice(0, max);
    const last = cut.charCodeAt(cut.length - 1);
    return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
  };

  it("guarda lo mismo que antes para una muestra de textos", () => {
    const pieces = ["a", "\u0000", "\uD83D", "\uDE00", "😀", "é", "\uDE00\uD83D", "xy"];
    const samples: string[] = ["", "texto normal", "😀".repeat(5)];
    for (const a of pieces) for (const b of pieces) for (const c of pieces) samples.push(a + b + c);
    for (const text of samples) {
      for (let max = 0; max <= text.length + 1; max += 1) {
        expect(clip(text, max)).toBe(before(text, max));
      }
    }
  });

  it("no parte una pareja en el borde", () => {
    expect(clip("ab😀cd", 3)).toBe("ab");
    expect(clip("ab😀cd", 4)).toBe("ab😀");
    expect(clip("ab\uD83Dcd", 3)).toBe("ab�");
  });

  it("un texto de 50 MB se limpia sobre lo mismo que uno de 100 KB", () => {
    const seen: number[] = [];
    const wrap = (name: "replace" | "replaceAll") => {
      const original = String.prototype[name] as (...args: unknown[]) => string;
      return vi.spyOn(String.prototype, name).mockImplementation(function (
        this: string,
        ...args: unknown[]
      ) {
        seen.push(this.length);
        return original.apply(this, args);
      } as never);
    };
    const spies = [wrap("replace"), wrap("replaceAll")];
    try {
      clip("x\u0000".repeat(25_000_000), 200);
      clip("x\u0000".repeat(50_000), 200);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(Math.max(...seen)).toBeLessThanOrEqual(200);
  });
});
