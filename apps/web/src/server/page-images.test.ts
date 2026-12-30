/**
 * The images of a published page (ADR 0212), on the server side and with a database: where the
 * address comes from and what is saved of it. What is tested:
 *
 * - whoever does not see the page does not ask for its images, and an old version receives the
 *   `409`;
 * - a widget or an option the type does not declare as an image cannot be asked for;
 * - the address written by the author comes from the options, even if the widget has no data, and
 *   carries
 *   no row; a widget without data hidden by a variable is not asked for;
 * - that of a column comes from the row of the result calculated with the permissions of whoever
 *   looks: a
 *   masked column or a row that does not reach them give no address;
 * - the copy is reused, belongs to each workspace and expires; a rejection is remembered and also
 *   expires;
 * - two equal requests at once are joined into one download, and one nobody waits for any more is
 *   cut;
 * - the cleanup deletes the expired and leaves the current.
 *
 * The people, stores and addresses are made up.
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

// The shapes run in a thread: here it starts already compiled (ADR 0263).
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
/** Two stores with the photo of their front. */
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
 * A fake type with two images: `photo`, a column of the data, and `logo`, a written address.
 * `title` is any text: it is not an image and cannot be asked for as such.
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

// Everything temporary comes from here: what is created is noted and deleted at the end.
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
/** The gallery: the photo of each store (a column) and the brand (written). */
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
/** The brand alone, without data: like the image widget. */
const brand = {
  id: "marca",
  type: "x-mentira-imagen",
  typeVersion: 1,
  layout: at(2),
  options: { logo: LOGO, title: "Marca" },
};
/** Any text: its type declares no images. */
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

/** Publishes the stores page and returns how to ask for one of its images. */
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

/** The result of the promise: the address, or the code and reason it was rejected with. */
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
    // The brand names no column: its `photo` does not exist.
    expect(await outcome(ask(ana, { widget: "marca", image: "photo", row: 0 }))).toBe(
      "validation_failed:unknown_image",
    );
  });

  it("un widget o una opción que el tipo no declara como imagen no se piden", async () => {
    const { ask } = await publishStores();
    // `title` is a text of the same type, and `text` that of a type without images: they have
    // written addresses, but they are not images.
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
    // The brand (without data: it goes through `withoutData`) is only seen with `modo` at
    // `con-marca`.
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
    // The gallery, which does not depend on the variable, keeps being asked for.
    expect(await ask(beto, { widget: "galeria", image: "logo" })).toBe(LOGO);
  });

  it("quien no ve la página no pide sus imágenes, y una versión vieja recibe el 409", async () => {
    const { ask, target, fotos, versionId } = await publishStores();
    const otherSpace = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    const outsider = await person("ines", OWNER_ROLE, otherSpace);
    expect(await outcome(ask(outsider, { widget: "marca", image: "logo" }))).toMatch(
      /^(not_found|forbidden)/,
    );
    // Republished: the version the viewer had is no longer the current one.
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
    // Beto only sees the south store: their row 0 is the south one, and they have no row 1.
    expect(await ask(beto, { widget: "galeria", image: "photo", row: 0 })).toBe(SUR);
    expect(await outcome(ask(beto, { widget: "galeria", image: "photo", row: 1 }))).toBe(
      "validation_failed:bad_row",
    );
    // The same row 0 is another store for Carla, who only sees the north one.
    expect(await ask(carla, { widget: "galeria", image: "photo", row: 0 })).toBe(NORTE);
    // Ana has no value of the attribute: with row access, none reaches them.
    expect(await outcome(ask(ana, { widget: "galeria", image: "photo", row: 0 }))).toBe(
      "validation_failed:bad_row",
    );
  });
});

// ── The copy ───────────────────────────────────────────────────────────────────────────

/** The PNG signature and its IHDR: 3 × 2 pixels. */
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 3,
  0, 0, 0, 2, 8, 6, 0, 0, 0,
]);
/** Whoever asks for the image, for their cap of downloads at once. */
const ASK = { person: "persona-de-prueba" };

/** A fake network that responds a PNG, or a 404 to what `missing` says, and counts. */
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
    // Another workspace with the same address does not use that copy.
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
    // Another workspace does not join: its copy is separate.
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
    // Waits for the download to reach the network, without a clock.
    await reached;
    expect(signals).toHaveLength(1);
    viewer.abort();
    await expect(pending).rejects.toThrow();
    expect(signals[0]?.aborted).toBe(true);
    // It was not remembered: the next view goes out to the network again.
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
    // A loose file, without an entry: from a cut write.
    await store.put(`${IMAGE_COPY_FOLDER}${space}/${"0".repeat(64)}.img`, PNG);
    // Something of another folder is not touched.
    await store.put("exportes/informe.csv", new TextEncoder().encode("a,b\n"));
    expect(await sweepImageCopies(deps)).toEqual({ kept: 1, deleted: 2 });
    const left = (await store.list()).map((f) => f.key).sort();
    expect(left).toHaveLength(2);
    expect(left).toContain("exportes/informe.csv");
    // The one left is the south one: it keeps being served without going back to the network.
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
