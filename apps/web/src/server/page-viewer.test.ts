/**
 * The installation's widget registry and the viewer's data door (task 9 of F2, ADR 0166), against a
 * real database: what the data route cannot deliver even if asked directly, and that without
 * `ENABLE_TEST_WIDGETS` the test types do not exist.
 */
import { createMemorySqlConnector, createSampleSource } from "@mixto/connectors/testing";
import { type Actor, OWNER_ROLE, plainColumn, uuidv7 } from "@mixto/core";
import { connection, type Database, group, page, pageVersion } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import * as brokenWidget from "@mixto/widget-x-mixto-prueba-rota";
import { load as brokenLoad } from "@mixto/widget-x-mixto-prueba-rota/client";
import * as valueWidget from "@mixto/widget-x-mixto-prueba-valor";
import { load as valueLoad } from "@mixto/widget-x-mixto-prueba-valor/client";
import { validatePageWidgets } from "@mixto/widgets";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WidgetDataPart } from "@/lib/viewer/protocol";
import { WIDGET_LOADERS } from "@/widgets-generated/client";
import { INSTALLED_WIDGETS, type InstalledWidget } from "@/widgets-generated/server";
import { createDataset, type DatasetDeps, saveVersion } from "./datasets";
import {
  findPageIdBySlug,
  loadViewerPage,
  openPageData,
  type PageDataProvider,
  servePageData,
} from "./page-viewer";
import { createPage, type PageDeps, publishPageVersion } from "./pages";
import { ShapeRunner } from "./shape-runner";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";
import { buildWidgetRegistry } from "./widgets";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);

const VALUE = "x-mixto-prueba-valor";
const BROKEN = "x-mixto-prueba-rota";

/**
 * The test widgets as the generator notes them with `MIXTO_BUILD_TEST_WIDGETS=1`. They come from
 * their packages and not from the generated registry: that way this test does not depend on how it
 * was built (ADR 0166).
 */
const TEST_WIDGETS: readonly InstalledWidget[] = [
  {
    package: "@mixto/widget-x-mixto-prueba-rota",
    type: BROKEN,
    exports: brokenWidget,
    clientLoad: brokenLoad,
  },
  {
    package: "@mixto/widget-x-mixto-prueba-valor",
    type: VALUE,
    exports: valueWidget,
    clientLoad: valueLoad,
  },
].map((w) => ({ ...w, origin: "external", testOnly: true }));

/** What is installed, with the test ones as they would enter a walkthrough build. */
const installed = [...INSTALLED_WIDGETS.filter((w) => !w.testOnly), ...TEST_WIDGETS];
const withTestWidgets = () => buildWidgetRegistry(installed, { testWidgets: true });
const factoryRegistry = () => buildWidgetRegistry(installed, { testWidgets: false });

describe("el registro de widgets de la instalación", () => {
  it("de fábrica, los tipos de prueba no existen para nadie", () => {
    const registry = factoryRegistry();
    expect(registry.get(VALUE)).toBeUndefined();
    expect(registry.get(BROKEN)).toBeUndefined();
    const testOnly = installed.filter((w) => w.testOnly).map((w) => w.type);
    expect(testOnly.sort()).toEqual([BROKEN, VALUE]);
    expect(registry.list().filter((m) => testOnly.includes(m.type))).toEqual([]);
  });

  it("con ellos activados se registran, con la carga que usa el navegador", () => {
    const registry = withTestWidgets();
    expect(registry.require(VALUE).load).toBe(valueLoad);
    expect(registry.require(BROKEN).load).toBe(brokenLoad);
  });

  it("el navegador y el servidor llevan la misma lista de tipos", () => {
    expect(Object.keys(WIDGET_LOADERS).sort()).toEqual(INSTALLED_WIDGETS.map((w) => w.type).sort());
  });

  it("un paquete que no sirve no se salta: se lanza nombrando cada uno", () => {
    const one = installed.find((w) => w.type === VALUE) as InstalledWidget;
    const broken: InstalledWidget[] = [
      { ...one, package: "@mixto/widget-sin-definicion", exports: {} },
      { ...one, package: "@mixto/widget-otro-tipo", type: "x-mixto-otro-tipo" },
      { ...one, package: "@mixto/widget-otra-carga", clientLoad: () => Promise.resolve(null) },
      { ...one, package: "@mixto/widget-como-catalogo", origin: "catalog" },
    ];
    let message = "";
    try {
      buildWidgetRegistry(broken, { testWidgets: true });
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toMatch(/sin-definicion: no exporta "widget"/);
    expect(message).toMatch(/otro-tipo: su carpeta es widget-x-mixto-otro-tipo/);
    expect(message).toMatch(/otra-carga: la carga de su definición/);
    expect(message).toMatch(/como-catalogo: .*reserved_type_name/);
  });
});

let t: TestDatabase;
let db: Database;
let pages: PageDeps;
let datasets: DatasetDeps;
let workspaceId = "";
let otherWorkspaceId = "";
let editor: Actor;
let viewer: Actor;
let outsider: Actor;
let dataset = "";
const groupId = uuidv7();

/** The real thread group, already compiled: here it does not go through Next. */
const reviewer = new ShapeRunner({
  size: 1,
  memoryMb: 512,
  rowsMb: 256,
  workerOptions: COMPILED,
});
afterAll(() => reviewer.close());

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  pages = { db, widgets: withTestWidgets(), reviewer };
  datasets = { db };

  workspaceId = await insertWorkspace(db, "visor", "XTS");
  otherWorkspaceId = await insertWorkspace(db, "vecino", "XTS");
  const owner = await addMember(
    db,
    workspaceId,
    (await insertUser(db, "ana@ejemplo.test")).id,
    OWNER_ROLE,
  );
  editor = await addMember(
    db,
    workspaceId,
    (await insertUser(db, "eva@ejemplo.test")).id,
    "editor",
  );
  viewer = await addMember(
    db,
    workspaceId,
    (await insertUser(db, "leo@ejemplo.test")).id,
    "viewer",
  );
  outsider = await addMember(
    db,
    otherWorkspaceId,
    (await insertUser(db, "otro@ejemplo.test")).id,
    OWNER_ROLE,
  );
  await db.insert(group).values({ id: groupId, workspaceId, name: "Ventas" });

  const [source] = await db
    .insert(connection)
    .values({
      workspaceId,
      name: "Fuente",
      connectorId: createMemorySqlConnector([createSampleSource()]).manifest.id,
      settingsVersion: 1,
      config: {},
    })
    .returning();
  if (!source) throw new Error("no connection");
  const created = await createDataset(datasets, owner, {
    workspaceId,
    connectionId: source.id,
    name: "ventas",
    query: "select 1",
    definition: {
      parameters: [],
      columns: [plainColumn("tienda", "text")],
      references: [],
      summaryOf: null,
    },
  });
  dataset = created.id;
  await saveVersion(datasets, owner, { workspaceId, datasetId: dataset, publish: true });
});

afterAll(async () => {
  await t?.drop();
});

const box = (y: number) => ({ x: 0, y, w: 12, h: 2 });
const widget = (id: string, y: number, extra: object = {}) => ({
  id,
  type: VALUE,
  typeVersion: 1,
  layout: { phone: box(y), tablet: box(y), desktop: box(y) },
  options: {},
  data: {
    dataset: "ventas",
    params: {},
    shape: { groupBy: ["tienda"] },
    slots: { values: ["tienda"] },
  },
  ...extra,
});

const document = () => ({
  schemaVersion: 1,
  title: "Página de prueba",
  datasets: { ventas: { id: dataset } },
  variables: {},
  widgets: [
    widget("uno", 0),
    widget("dos", 2),
    widget("de_grupo", 4, { visibleWhen: [{ kind: "group", groups: [groupId] }] }),
  ],
});

let slugs = 0;
async function newPage(publish: boolean) {
  const slug = `pagina-${++slugs}`;
  const made = await createPage(pages, editor, {
    workspaceId,
    name: slug,
    slug,
    document: document(),
  });
  const versionId = made.version.id;
  const target = { workspaceId, pageId: made.page.id };
  if (publish) {
    await publishPageVersion(pages, editor, { ...target, versionId });
  }
  return { slug, target, versionId, check: made.check };
}

const ask = (versionId: string, widgets = ["uno", "dos"]) => ({ versionId, widgets });

/** A test implementation of whoever calculates the data: notes whether it was called. */
function testProvider() {
  const calls: string[][] = [];
  const provide: PageDataProvider = async function* (open) {
    calls.push(open.widgets.map((w) => w.id));
    for (const w of [...open.widgets.map((x) => x.id), "de_grupo", "inventado"]) {
      yield { widget: w, status: "forbidden" } satisfies WidgetDataPart;
    }
  };
  return { calls, provide };
}

const collect = async (parts: AsyncIterable<WidgetDataPart>) => {
  const out: string[] = [];
  for await (const part of parts) out.push(part.widget);
  return out;
};

describe("lo que la ruta de datos no puede entregar", () => {
  it("de una publicada entrega solo los widgets pedidos que la persona ve", async () => {
    const made = await newPage(true);
    const { provide, calls } = testProvider();
    for (const actor of [viewer, editor]) {
      const parts = await servePageData(pages, actor, made.target, ask(made.versionId), provide);
      expect(await collect(parts)).toEqual(["uno", "dos"]);
    }
    expect(calls).toEqual([
      ["uno", "dos"],
      ["uno", "dos"],
    ]);
  });

  it("de una sin publicar, nada: ni a quien la edita", async () => {
    const made = await newPage(false);
    for (const actor of [viewer, editor]) {
      const { provide, calls } = testProvider();
      await expect(
        servePageData(pages, actor, made.target, ask(made.versionId), provide),
      ).rejects.toMatchObject({ code: "not_found" });
      expect(calls).toEqual([]);
    }
  });

  it("de otro espacio, nada: ni preguntando por el propio ni por el ajeno", async () => {
    const made = await newPage(true);
    for (const target of [made.target, { ...made.target, workspaceId: otherWorkspaceId }]) {
      const { provide, calls } = testProvider();
      await expect(
        servePageData(pages, outsider, target, ask(made.versionId), provide),
      ).rejects.toMatchObject({ code: expect.stringMatching(/not_found|forbidden/) });
      expect(calls).toEqual([]);
    }
  });

  it("de una versión que ya no es la publicada, nada", async () => {
    const made = await newPage(true);
    await expect(openPageData(pages, viewer, made.target, ask(uuidv7()))).rejects.toMatchObject({
      code: "conflict",
      details: { reason: "stale_page_version" },
    });
  });

  it("un widget oculto, uno que no existe o uno repetido rechazan la petición entera", async () => {
    const made = await newPage(true);
    for (const widgets of [["de_grupo"], ["inventado"], ["uno", "uno"]]) {
      await expect(
        openPageData(pages, viewer, made.target, ask(made.versionId, widgets)),
      ).rejects.toMatchObject({ code: "validation_failed", details: { reason: "unknown_widget" } });
    }
  });
});

describe("lo que recibe el navegador", () => {
  it("names the dates it is showing, and none without a single date range (ADR 0297)", async () => {
    const without = await newPage(true);
    const range = { from: "2027-01-04", to: "2027-01-10" };
    const slug = "with-a-period";
    const made = await createPage(pages, editor, {
      workspaceId,
      name: slug,
      slug,
      document: {
        ...document(),
        variables: { dates: { type: "date_range", default: { kind: "fixed", ...range } } },
      },
    });
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pages, editor, { ...target, versionId: made.version.id });
    const periodOf = async (at: typeof target) => {
      const loaded = await loadViewerPage(pages, viewer, at);
      return loaded.kind === "published" ? loaded.view.period : "not published";
    };
    expect(await periodOf(target)).toEqual(range);
    expect(await periodOf(without.target)).toBeNull();
  });

  it("no trae el enlace de datos, ni el widget que la persona no ve", async () => {
    const made = await newPage(true);
    const loaded = await loadViewerPage(pages, viewer, made.target);
    expect(loaded.kind).toBe("published");
    if (loaded.kind !== "published") return;
    expect(loaded.view.widgets.map((w) => w.id)).toEqual(["uno", "dos"]);
    const sent = JSON.stringify(loaded.view);
    expect(sent).not.toContain(dataset);
    expect(sent).not.toContain("groupBy");
    expect(sent).not.toContain("de_grupo");
  });

  it("cada página que abre un widget llega con su dirección, solo si es de este espacio y está publicada", async () => {
    const published = await newPage(true);
    const unpublished = await newPage(false);
    // A published page of the other workspace, with the same name at the address that must not come
    // out.
    const foreign = await createPage(pages, outsider, {
      workspaceId: otherWorkspaceId,
      name: "ajena",
      slug: "ajena",
      document: { schemaVersion: 1, title: "Ajena", datasets: {}, variables: {}, widgets: [] },
    });
    await publishPageVersion(pages, outsider, {
      workspaceId: otherWorkspaceId,
      pageId: foreign.page.id,
      versionId: foreign.version.id,
    });
    const opens = (ids: readonly string[]) =>
      ids.map((id) => ({ on: "select", action: "open_page", page: id, pass: {} }));
    // An indicator card (version 2) that opens each destination on touching it.
    const opener = (ids: readonly string[]) => ({
      id: "abre",
      type: "kpi-card",
      typeVersion: 2,
      layout: { phone: box(6), tablet: box(6), desktop: box(6) },
      options: {},
      data: {
        dataset: "ventas",
        params: {},
        shape: { measures: [{ name: "filas", agg: "count_rows" }] },
        slots: { value: ["filas"] },
      },
      interactions: opens(ids),
    });
    const withOpener = (ids: readonly string[]) => ({
      ...document(),
      widgets: [...document().widgets, opener(ids)],
    });
    const mine = [published.target.pageId, unpublished.target.pageId];
    const made = await createPage(pages, editor, {
      workspaceId,
      name: "abre-otras",
      slug: "abre-otras",
      document: withOpener(mine),
    });
    expect(made.check.problems).toEqual([]);
    const target = { workspaceId, pageId: made.page.id };
    await publishPageVersion(pages, editor, { ...target, versionId: made.version.id });
    // Publishing does not let one name a page of another workspace; the viewer does not trust that:
    // here a version that names it, written by hand in the database, is left as the published one.
    const [forged] = await db
      .insert(pageVersion)
      .values({
        workspaceId,
        pageId: made.page.id,
        number: 2,
        schemaVersion: 1,
        document: withOpener([...mine, foreign.page.id]),
        datasetIds: [dataset],
      })
      .returning({ id: pageVersion.id });
    if (!forged) throw new Error("no se escribió la versión");
    await db.update(page).set({ publishedVersionId: forged.id }).where(eq(page.id, made.page.id));

    const loaded = await loadViewerPage(pages, viewer, target);
    if (loaded.kind !== "published") throw new Error(`no se publicó: ${loaded.kind}`);
    const actions = loaded.view.widgets.find((w) => w.id === "abre")?.interactions ?? [];
    expect(actions.map((a) => (a.action === "open_page" ? a.slug : "otra"))).toEqual([
      published.slug,
      null,
      null,
    ]);
    // The destination id does not travel: the browser only receives the address.
    const sent = JSON.stringify(loaded.view);
    expect(sent).not.toContain(published.target.pageId);
    expect(sent).not.toContain(unpublished.target.pageId);
    expect(sent).not.toContain(foreign.page.id);
    expect(sent).not.toContain("ajena");
  });

  it("una sin publicar: no existe para el lector y quien edita sabe que falta publicarla", async () => {
    const made = await newPage(false);
    await expect(loadViewerPage(pages, viewer, made.target)).rejects.toMatchObject({
      code: "not_found",
    });
    expect((await loadViewerPage(pages, editor, made.target)).kind).toBe("unpublished");
  });

  it("la dirección corta se busca en el espacio", async () => {
    const made = await newPage(true);
    expect(await findPageIdBySlug(db, workspaceId, made.slug)).toBe(made.target.pageId);
    for (const [space, slug] of [
      [otherWorkspaceId, made.slug],
      [workspaceId, "no-existe"],
      [workspaceId, "NO VALE"],
    ] as const) {
      await expect(findPageIdBySlug(db, space, slug)).rejects.toMatchObject({ code: "not_found" });
    }
  });

  it("sin los widgets de prueba, la página no se publica y el visor no los dibuja", async () => {
    const factory: PageDeps = { db, widgets: factoryRegistry(), reviewer };
    const checked = validatePageWidgets(document(), factory.widgets);
    expect(checked.ok ? [] : checked.problems.map((p) => p.reason)).toEqual([
      "unknown_widget_type",
      "unknown_widget_type",
      "unknown_widget_type",
    ]);
    const made = await createPage(factory, editor, {
      workspaceId,
      name: "de fábrica",
      slug: "de-fabrica",
      document: document(),
    });
    await expect(
      publishPageVersion(factory, editor, {
        workspaceId,
        pageId: made.page.id,
        versionId: made.version.id,
      }),
    ).rejects.toMatchObject({ code: "validation_failed" });
    // One published when they were enabled: without them, none is drawn or asks for data.
    const published = await newPage(true);
    const loaded = await loadViewerPage(factory, viewer, published.target);
    expect(loaded.kind === "published" && loaded.view.widgets.map((w) => w.status)).toEqual([
      "unavailable",
      "unavailable",
    ]);
    await expect(
      openPageData(factory, viewer, published.target, ask(published.versionId)),
    ).rejects.toMatchObject({ code: "validation_failed" });
  });
});
