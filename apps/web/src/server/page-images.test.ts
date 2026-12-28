/**
 * Las imágenes de una página publicada (ADR 0212), del lado del servidor y con base: de dónde sale
 * la dirección y qué se guarda de ella. Lo que se prueba:
 *
 * - quien no ve la página no pide sus imágenes, y una versión vieja recibe el `409`;
 * - un widget o una opción que el tipo no declara como imagen no se pueden pedir;
 * - la dirección escrita por el autor sale de las opciones, aunque el widget no tenga datos, y no
 *   lleva fila; un widget sin datos oculto por una variable no se pide;
 * - la de una columna sale de la fila del resultado calculado con los permisos de quien mira: una
 *   columna enmascarada o una fila que no le llega no dan dirección;
 * - la copia se reutiliza, es de cada espacio y vence; un rechazo se recuerda y también vence;
 * - dos pedidos iguales a la vez se juntan en una descarga, y una que ya nadie espera se corta;
 * - la limpieza borra lo vencido y deja lo vigente.
 *
 * Las personas, las tiendas y las direcciones son inventadas.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ConnectorNetwork, createConnectorRegistry } from "@mixto/connectors";
import {
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  type MemorySource,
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
  OWNER_ROLE,
  plainColumn,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import type { Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createMemoryCache,
  createPostgresCache,
  createResultCache,
  type FileStore,
} from "@mixto/platform";
import { optionFieldRef, type WidgetDefinition, type WidgetRegistry } from "@mixto/widgets";
import { labelsFor, mockRegistry, text } from "@mixto/widgets/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, saveVersion } from "./datasets";
import { ImageFetches } from "./image-fetch-slots";
import {
  IMAGE_COPY_FOLDER,
  IMAGE_COPY_TTL_MS,
  IMAGE_FAILURE_TTL_MS,
  type ImageAsk,
  imageCopy,
  imageUrlFor,
  sweepImageCopies,
} from "./page-images";
import { createPage, publishPageVersion, savePageVersion } from "./pages";
import { fingerprintKey, type QueryRunDeps } from "./query-run";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";
import { appJobsOf, IMAGE_COPY_SWEEP_KIND } from "./tick";

// Las formas corren en un hilo: aquí arranca ya compilado (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const CEILING = {
  maxRows: 1000,
  timeoutMs: 10_000,
  maxResultBytes: 1024 * 1024,
  maxBytesRead: 1e9,
};
const KEY = fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456");

const NORTE = "https://fotos.ejemplo.test/tiendas/norte.png";
const SUR = "https://fotos.ejemplo.test/tiendas/sur.png";
const LOGO = "https://marcas.ejemplo.test/logo.png";
/** Dos tiendas con la foto de su fachada. */
const STORES = {
  path: ["tienda", "fotos"],
  kind: "table" as const,
  columns: [
    { name: "region", type: "text" as const },
    { name: "foto", type: "text" as const },
  ],
  rows: [
    ["norte", NORTE],
    ["sur", SUR],
  ],
};

/**
 * Un tipo de mentira con dos imágenes: `photo`, una columna de los datos, y `logo`, una dirección
 * escrita. `title` es un texto cualquiera: no es imagen y no se puede pedir como tal.
 */
const IMAGE_OPTIONS = z.strictObject({
  photo: optionFieldRef().nullable().default(null),
  logo: z.string().max(2048).default(""),
  title: z.string().max(200).default(""),
});
const imageType: WidgetDefinition = {
  ...text,
  manifest: { ...text.manifest, type: "x-mentira-imagen" },
  versions: {
    1: {
      ...(text.versions[1] as NonNullable<(typeof text.versions)[1]>),
      options: IMAGE_OPTIONS,
      optionLabels: labelsFor(IMAGE_OPTIONS),
      images: ["photo", "logo"],
    },
  },
};

function registry(): WidgetRegistry {
  const widgets = mockRegistry();
  widgets.register(imageType, "external");
  return widgets;
}

let t: TestDatabase;
let db: Database;
let dir: string;
let files: FileStore;
let source: MemorySource;
let workspaceId: string;
let ana: Actor;

// Todo lo temporal sale de aquí: lo que se crea queda anotado y se borra al final.
const temporales: string[] = [];
async function carpetaTemporal(prefijo: string): Promise<string> {
  const carpeta = await mkdtemp(join(tmpdir(), prefijo));
  temporales.push(carpeta);
  return carpeta;
}

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  dir = await carpetaTemporal("mixto-imagenes-");
  files = createDiskFileStore(dir);
});
afterAll(async () => {
  await t?.drop();
  for (const carpeta of temporales) await rm(carpeta, { recursive: true, force: true });
});

const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
  workerOptions: COMPILED,
});
afterAll(() => runner.close());

function queryDeps(): QueryRunDeps {
  const connectors = createConnectorRegistry();
  connectors.register(createMemorySqlConnector([source]));
  const cache = createPostgresCache(db);
  return {
    db,
    box,
    registry: connectors,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
    limits: CEILING,
    concurrency: { maxConcurrent: 4, maxWaiting: 16, maxWaitMs: 5000 },
    fingerprintKey: KEY,
    queryCache: {
      results: createResultCache({
        cache,
        files,
        inlineMaxBytes: 256 * 1024,
        maxAgeMs: 24 * 3600_000,
        pollMs: { min: 10, max: 50 },
      }),
      cache,
      installation: { kind: "none" },
      maxAgeMs: 24 * 3600_000,
      now: () => new Date(),
    },
  };
}

const pageDeps = () => ({ db, widgets: registry(), reviewer: runner });

beforeEach(async () => {
  await db.execute(sql`truncate query_slot, cache_entry`);
  source = createSampleSource({ tables: [STORES] });
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  ana = await addMember(
    db,
    workspaceId,
    (await insertUser(db, `ana-${uuidv7()}@ejemplo.test`)).id,
    OWNER_ROLE,
  );
});

const person = async (name: string, role = "viewer", space = workspaceId) =>
  addMember(db, space, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);

async function storesDataset(): Promise<string> {
  const connection = await createConnection(roomy(queryDeps()), ana, {
    workspaceId,
    name: `Tiendas ${uuidv7().slice(-6)}`,
    connectorId: "memory-sql",
    config: { host: SAMPLE_HOST, port: SAMPLE_PORT, user: "lectora", password: SAMPLE_PASSWORD },
  });
  const created = await createDataset({ db }, ana, {
    workspaceId,
    connectionId: connection.id,
    name: `Fotos ${uuidv7().slice(-6)}`,
    query: 'select * from "tienda"."fotos"',
    definition: {
      parameters: [],
      columns: [plainColumn("region", "text"), plainColumn("foto", "text")],
      references: [],
      summaryOf: null,
    },
  });
  await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
  return created.id;
}

const at = (y: number) => {
  const cell = { x: 0, y, w: 3, h: 2 };
  return { phone: cell, tablet: cell, desktop: cell };
};
/** La galería: la foto de cada tienda (una columna) y la marca (escrita). */
const gallery = {
  id: "galeria",
  type: "x-mentira-imagen",
  typeVersion: 1,
  layout: at(0),
  options: {
    photo: { kind: "field", field: "foto" },
    logo: LOGO,
    title: "Tiendas",
  },
  data: { dataset: "fotos", params: {}, slots: { values: ["region", "foto"] } },
};
/** La marca sola, sin datos: como el widget de imagen. */
const brand = {
  id: "marca",
  type: "x-mentira-imagen",
  typeVersion: 1,
  layout: at(2),
  options: { logo: LOGO, title: "Marca" },
};
/** Un texto cualquiera: su tipo no declara imágenes. */
const note = {
  id: "nota",
  type: "text",
  typeVersion: 1,
  layout: at(4),
  options: { text: LOGO },
};

const documentOf = (fotos: string) => ({
  schemaVersion: 1,
  title: "Las tiendas",
  datasets: { fotos: { id: fotos } },
  variables: {},
  widgets: [gallery, brand, note],
});

/** Publica la página de las tiendas y devuelve cómo pedir una de sus imágenes. */
async function publishStores(document: (fotos: string) => object = documentOf) {
  const fotos = await storesDataset();
  const made = await createPage(pageDeps(), ana, {
    workspaceId,
    name: `Tiendas ${uuidv7().slice(-6)}`,
    slug: `tiendas-${uuidv7().slice(-12)}`,
    document: document(fotos),
  });
  expect(made.check.problems).toEqual([]);
  const target = { workspaceId, pageId: made.page.id };
  await publishPageVersion(pageDeps(), ana, { ...target, versionId: made.version.id });
  const ask = (actor: Actor, wanted: Omit<ImageAsk, "versionId">, versionId = made.version.id) =>
    imageUrlFor(
      pageDeps(),
      queryDeps(),
      actor,
      target,
      { versionId, ...wanted },
      {
        parallel: 4,
        registerDenied: () => {},
        runner,
      },
    );
  return { fotos, target, versionId: made.version.id, ask };
}

/** El resultado de la promesa: la dirección, o el código y la razón con que se rechazó. */
async function outcome(promise: Promise<string>): Promise<string> {
  try {
    return await promise;
  } catch (error) {
    if (!isAppError(error)) throw error;
    const reason: unknown = error.details.reason;
    return typeof reason === "string" ? `${error.code}:${reason}` : error.code;
  }
}

describe("de dónde sale la dirección", () => {
  it("la escrita por el autor sale de las opciones, también en un widget sin datos, y no lleva fila", async () => {
    const { ask } = await publishStores();
    const beto = await person("beto");
    expect(await ask(beto, { widget: "galeria", image: "logo" })).toBe(LOGO);
    expect(await ask(beto, { widget: "marca", image: "logo" })).toBe(LOGO);
    expect(await outcome(ask(beto, { widget: "marca", image: "logo", row: 0 }))).toBe(
      "validation_failed:bad_row",
    );
  });

  it("la de una columna sale de la fila pedida, y sin fila no hay dirección", async () => {
    const { ask } = await publishStores();
    expect(await ask(ana, { widget: "galeria", image: "photo", row: 0 })).toBe(NORTE);
    expect(await ask(ana, { widget: "galeria", image: "photo", row: 1 })).toBe(SUR);
    expect(await outcome(ask(ana, { widget: "galeria", image: "photo", row: 2 }))).toBe(
      "validation_failed:bad_row",
    );
    expect(await outcome(ask(ana, { widget: "galeria", image: "photo" }))).toBe(
      "validation_failed:bad_row",
    );
    // La marca no nombra columna: su `photo` no existe.
    expect(await outcome(ask(ana, { widget: "marca", image: "photo", row: 0 }))).toBe(
      "validation_failed:unknown_image",
    );
  });

  it("un widget o una opción que el tipo no declara como imagen no se piden", async () => {
    const { ask } = await publishStores();
    // `title` es un texto del mismo tipo, y `text` el de un tipo sin imágenes: tienen direcciones
    // escritas, pero no son imágenes.
    expect(await outcome(ask(ana, { widget: "galeria", image: "title" }))).toBe(
      "validation_failed:unknown_image",
    );
    expect(await outcome(ask(ana, { widget: "nota", image: "text" }))).toBe(
      "validation_failed:unknown_image",
    );
    expect(await outcome(ask(ana, { widget: "otro", image: "logo" }))).toBe(
      "validation_failed:unknown_widget",
    );
  });

  it("un widget sin datos oculto por una variable no se pide; con el valor que lo muestra, sí", async () => {
    // La marca (sin datos: pasa por `withoutData`) solo se ve con `modo` en `con-marca`.
    const { ask } = await publishStores((fotos) => ({
      ...documentOf(fotos),
      variables: { modo: { type: "choice", default: "sin-marca" } },
      widgets: [
        gallery,
        { ...brand, visibleWhen: [{ kind: "variable_in", name: "modo", values: ["con-marca"] }] },
        note,
      ],
    }));
    const beto = await person("beto");
    expect(await outcome(ask(beto, { widget: "marca", image: "logo" }))).toBe(
      "validation_failed:unknown_widget",
    );
    expect(
      await outcome(ask(beto, { widget: "marca", image: "logo", variables: { modo: "otro" } })),
    ).toBe("validation_failed:unknown_widget");
    expect(
      await ask(beto, { widget: "marca", image: "logo", variables: { modo: "con-marca" } }),
    ).toBe(LOGO);
    // La galería, que no depende de la variable, se sigue pidiendo.
    expect(await ask(beto, { widget: "galeria", image: "logo" })).toBe(LOGO);
  });

  it("quien no ve la página no pide sus imágenes, y una versión vieja recibe el 409", async () => {
    const { ask, target, fotos, versionId } = await publishStores();
    const otherSpace = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const outsider = await person("ines", OWNER_ROLE, otherSpace);
    expect(await outcome(ask(outsider, { widget: "marca", image: "logo" }))).toMatch(
      /^(not_found|forbidden)/,
    );
    // Republicada: la versión que tenía el visor ya no es la de ahora.
    const next = await savePageVersion(pageDeps(), ana, {
      ...target,
      baseNumber: 1,
      document: documentOf(fotos),
    });
    await publishPageVersion(pageDeps(), ana, { ...target, versionId: next.version.id });
    expect(await outcome(ask(ana, { widget: "marca", image: "logo" }, versionId))).toBe(
      "conflict:stale_page_version",
    );
    expect(await ask(ana, { widget: "marca", image: "logo" }, next.version.id)).toBe(LOGO);
  });

  it("una columna enmascarada para quien mira no da dirección; para quien la ve, sí", async () => {
    const { ask, fotos } = await publishStores();
    const beto = await person("beto");
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: fotos,
      rows: [],
      columns: [{ column: "foto", class: "sensitive" }],
    });
    expect(await outcome(ask(beto, { widget: "galeria", image: "photo", row: 0 }))).toBe(
      "validation_failed:bad_row",
    );
    expect(await ask(ana, { widget: "galeria", image: "photo", row: 0 })).toBe(NORTE);
  });

  it("la fila sale del resultado de quien mira: con acceso por fila, la segunda no le llega", async () => {
    const { ask, fotos } = await publishStores();
    const beto = await person("beto");
    const carla = await person("carla");
    const region = await createUserAttribute({ db }, ana, {
      workspaceId,
      key: "region",
      type: "text",
    });
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: region.id,
      subject: { userId: beto.userId },
      grant: { all: false, values: ["sur"] },
    });
    await setAttributeGrant({ db }, ana, {
      workspaceId,
      attributeId: region.id,
      subject: { userId: carla.userId },
      grant: { all: false, values: ["norte"] },
    });
    await setDatasetAccess({ db }, ana, {
      workspaceId,
      datasetId: fotos,
      rows: [{ column: "region", attributeId: region.id }],
      columns: [],
    });
    // Beto solo ve la tienda del sur: su fila 0 es la del sur, y no tiene fila 1.
    expect(await ask(beto, { widget: "galeria", image: "photo", row: 0 })).toBe(SUR);
    expect(await outcome(ask(beto, { widget: "galeria", image: "photo", row: 1 }))).toBe(
      "validation_failed:bad_row",
    );
    // La misma fila 0 es otra tienda para Carla, que solo ve la del norte.
    expect(await ask(carla, { widget: "galeria", image: "photo", row: 0 })).toBe(NORTE);
    // Ana no tiene valor del atributo: con acceso por fila, no le llega ninguna.
    expect(await outcome(ask(ana, { widget: "galeria", image: "photo", row: 0 }))).toBe(
      "validation_failed:bad_row",
    );
  });
});

// ── La copia ───────────────────────────────────────────────────────────────────────────

/** La firma de PNG y su IHDR: 3 × 2 píxeles. */
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 3,
  0, 0, 0, 2, 8, 6, 0, 0, 0,
]);
/** Quien pide la imagen, para su tope de descargas a la vez. */
const ASK = { person: "persona-de-prueba" };

/** Una red de mentira que responde un PNG, o un 404 a lo que diga `missing`, y cuenta. */
function countingNetwork(missing: ReadonlySet<string> = new Set()) {
  const asked: string[] = [];
  const network: ConnectorNetwork = {
    endpoint: () => Promise.reject(new Error("not used")),
    fetch: async (url) => {
      asked.push(String(url));
      if (missing.has(String(url))) return new Response("no", { status: 404 });
      return new Response(PNG.slice(), { status: 200, headers: { "content-type": "image/png" } });
    },
  };
  return { network, asked };
}

function clock() {
  let now = Date.UTC(2026, 10, 29, 12, 0, 0);
  return {
    now: () => new Date(now),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("la copia", () => {
  it("se reutiliza, es de cada espacio y vence a la hora", async () => {
    const time = clock();
    const cache = createMemoryCache({ now: time.now });
    const { network, asked } = countingNetwork();
    const deps = { cache, files, network, fetches: new ImageFetches() };
    const space = uuidv7();
    const first = await imageCopy(deps, space, NORTE, ASK);
    expect(first.type).toBe("image/png");
    expect([...first.body]).toEqual([...PNG]);
    const again = await imageCopy(deps, space, NORTE, ASK);
    expect([...again.body]).toEqual([...PNG]);
    expect(asked).toEqual([NORTE]);
    // Otro espacio con la misma dirección no usa esa copia.
    await imageCopy(deps, uuidv7(), NORTE, ASK);
    expect(asked).toEqual([NORTE, NORTE]);
    time.advance(IMAGE_COPY_TTL_MS - 1000);
    await imageCopy(deps, space, NORTE, ASK);
    expect(asked).toHaveLength(2);
    time.advance(2000);
    await imageCopy(deps, space, NORTE, ASK);
    expect(asked).toHaveLength(3);
  });

  it("sin el archivo (la limpieza lo borró entre medio), se vuelve a traer", async () => {
    const cache = createMemoryCache();
    const { network, asked } = countingNetwork();
    const space = uuidv7();
    const deps = { cache, files, network, fetches: new ImageFetches() };
    await imageCopy(deps, space, SUR, ASK);
    for (const file of await files.list(`${IMAGE_COPY_FOLDER}${space}/`))
      await files.delete(file.key);
    const back = await imageCopy(deps, space, SUR, ASK);
    expect([...back.body]).toEqual([...PNG]);
    expect(asked).toEqual([SUR, SUR]);
  });

  it("dos vistas que piden a la vez la misma imagen sin copia la traen una sola vez", async () => {
    const cache = createMemoryCache();
    const { network, asked } = countingNetwork();
    const fetches = new ImageFetches();
    const deps = { cache, files, network, fetches };
    const space = uuidv7();
    const got = await Promise.all(
      ["ana", "beto", "carla", "ana", "beto"].map((who) =>
        imageCopy(deps, space, NORTE, { person: who }),
      ),
    );
    expect(asked).toEqual([NORTE]);
    for (const image of got) expect([...image.body]).toEqual([...PNG]);
    // Otro espacio no se junta: su copia es aparte.
    await Promise.all([imageCopy(deps, space, SUR, ASK), imageCopy(deps, uuidv7(), SUR, ASK)]);
    expect(asked).toEqual([NORTE, SUR, SUR]);
    expect(fetches.state).toEqual({ running: 0, queued: 0, shared: 0 });
  });

  it("si ya nadie espera la imagen, la descarga se corta y el corte no se recuerda como rechazo", async () => {
    const cache = createMemoryCache();
    const signals: AbortSignal[] = [];
    let arrived: () => void = () => {};
    const reached = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const hanging: ConnectorNetwork = {
      endpoint: () => Promise.reject(new Error("not used")),
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal;
          arrived();
          if (signal) {
            signals.push(signal);
            signal.addEventListener("abort", () => reject(new Error("cortada")), { once: true });
          }
        }),
    };
    const deps = { cache, files, network: hanging, fetches: new ImageFetches() };
    const space = uuidv7();
    const viewer = new AbortController();
    const pending = imageCopy(deps, space, LOGO, { person: "ana", signal: viewer.signal });
    // Espera a que la descarga llegue a la red, sin reloj.
    await reached;
    expect(signals).toHaveLength(1);
    viewer.abort();
    await expect(pending).rejects.toThrow();
    expect(signals[0]?.aborted).toBe(true);
    // No quedó recordado: la próxima vista sale a la red otra vez.
    const { network, asked } = countingNetwork();
    await imageCopy({ ...deps, network }, space, LOGO, ASK);
    expect(asked).toEqual([LOGO]);
  });

  it("un rechazo se recuerda cinco minutos y después se intenta otra vez", async () => {
    const time = clock();
    const cache = createMemoryCache({ now: time.now });
    const { network, asked } = countingNetwork(new Set([LOGO]));
    const deps = { cache, files, network, fetches: new ImageFetches() };
    const space = uuidv7();
    const reason = (promise: Promise<unknown>) =>
      promise.then(
        () => "fetched",
        (error: unknown) => (isAppError(error) ? `${error.code}:${error.details.reason}` : error),
      );
    expect(await reason(imageCopy(deps, space, LOGO, ASK))).toBe("source_error:bad_status");
    expect(await reason(imageCopy(deps, space, LOGO, ASK))).toBe("source_error:bad_status");
    expect(asked).toEqual([LOGO]);
    time.advance(IMAGE_FAILURE_TTL_MS + 1000);
    expect(await reason(imageCopy(deps, space, LOGO, ASK))).toBe("source_error:bad_status");
    expect(asked).toEqual([LOGO, LOGO]);
  });

  it("la limpieza borra las copias vencidas y lo que no tiene entrada, y deja las vigentes", async () => {
    const time = clock();
    const cache = createMemoryCache({ now: time.now });
    const store = createDiskFileStore(await carpetaTemporal("mixto-imagenes-limpieza-"));
    const { network } = countingNetwork();
    const deps = { cache, files: store, network, fetches: new ImageFetches() };
    const space = uuidv7();
    await imageCopy(deps, space, NORTE, ASK);
    time.advance(IMAGE_COPY_TTL_MS + 1000);
    await imageCopy(deps, space, SUR, ASK);
    // Un archivo suelto, sin entrada: de una escritura cortada.
    await store.put(`${IMAGE_COPY_FOLDER}${space}/${"0".repeat(64)}.img`, PNG);
    // Algo de otra carpeta no se toca.
    await store.put("exportes/informe.csv", new TextEncoder().encode("a,b\n"));
    expect(await sweepImageCopies(deps)).toEqual({ kept: 1, deleted: 2 });
    const left = (await store.list()).map((f) => f.key).sort();
    expect(left).toHaveLength(2);
    expect(left).toContain("exportes/informe.csv");
    // La que queda es la del sur: se sigue sirviendo sin volver a la red.
    const { network: quiet, asked } = countingNetwork();
    await imageCopy({ ...deps, network: quiet }, space, SUR, ASK);
    expect(asked).toEqual([]);
  });

  it("la limpieza es una tarea de cada hora, con la caché de la instalación", async () => {
    const time = clock();
    const cache = createMemoryCache({ now: time.now });
    const store = createDiskFileStore(await carpetaTemporal("mixto-imagenes-tarea-"));
    const space = uuidv7();
    await imageCopy(
      { cache, files: store, network: countingNetwork().network, fetches: new ImageFetches() },
      space,
      NORTE,
      ASK,
    );
    time.advance(IMAGE_COPY_TTL_MS + 1000);
    const job = appJobsOf(
      () => ({
        ...queryDeps(),
        files: store,
        jobTimeoutMs: 60_000,
        resultTtlMs: 60_000,
        resident: true,
      }),
      cache,
    ).find((entry) => entry.definition.kind === IMAGE_COPY_SWEEP_KIND);
    expect(job?.schedule).toBe("every 1h");
    await job?.definition.run({
      db,
      now: time.now(),
      signal: new AbortController().signal,
      logger: createLogger({ level: "error", sink: () => {} }),
      job: { id: uuidv7(), kind: IMAGE_COPY_SWEEP_KIND, workspaceId: null, payload: null },
    });
    expect(await store.list(IMAGE_COPY_FOLDER)).toEqual([]);
  });
});
