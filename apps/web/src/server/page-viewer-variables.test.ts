/**
 * The variables on the server side of the viewer (ADR 0178), against a real database: with which
 * values the page is drawn, which widgets travel with them and that the data door does not trust
 * what the browser sends. The data is made up.
 */
import { createMemorySqlConnector, createSampleSource } from "@mixto/connectors/testing";
import { type Actor, OWNER_ROLE, pageStateDocument, plainColumn } from "@mixto/core";
import { connection, userPageState } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import * as valueWidget from "@mixto/widget-x-mixto-prueba-valor";
import { load as valueLoad } from "@mixto/widget-x-mixto-prueba-valor/client";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPageDocument } from "@/lib/page-editor/document";
import { resolveVariables } from "@/lib/viewer/variables-resolve";
import { createDataset, saveVersion } from "./datasets";
import { readPagePreference, rememberPageVariables } from "./page-preference";
import { loadViewerPage, openPageData, servePageData } from "./page-viewer";
import { createPage, type PageDeps, type PageTarget, publishPageVersion } from "./pages";
import { ShapeRunner } from "./shape-runner";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";
import { buildWidgetRegistry } from "./widgets";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);

const VALUE = "x-mixto-prueba-valor";

let t: TestDatabase;
let pages: PageDeps;
let viewer: Actor;
let target: PageTarget;
let versionId = "";
let owner: Actor;

const box = (y: number) => ({ x: 0, y, w: 12, h: 2 });
const widget = (id: string, y: number, extra: object = {}, filters: object[] = []) => ({
  id,
  type: VALUE,
  typeVersion: 1,
  layout: { phone: box(y), tablet: box(y), desktop: box(y) },
  options: {},
  data: {
    dataset: "ventas",
    params: {},
    shape: { groupBy: ["tienda"], ...(filters.length > 0 ? { filters } : {}) },
    slots: { values: ["tienda"] },
  },
  ...extra,
});
const byRegion = { field: "tienda", op: "eq", value: { kind: "variable", name: "region" } };

beforeAll(async () => {
  t = await createTestDatabase();
  const db = t.db;
  const registry = buildWidgetRegistry(
    [
      {
        package: "@mixto/widget-x-mixto-prueba-valor",
        type: VALUE,
        exports: valueWidget,
        clientLoad: valueLoad,
        origin: "external",
        testOnly: true,
      },
    ],
    { testWidgets: true },
  );
  pages = { db, widgets: registry, reviewer };
  const workspaceId = await insertWorkspace(db, "variables", "XTS");
  owner = await addMember(
    db,
    workspaceId,
    (await insertUser(db, "ana@ejemplo.test")).id,
    OWNER_ROLE,
  );
  viewer = await addMember(
    db,
    workspaceId,
    (await insertUser(db, "leo@ejemplo.test")).id,
    "viewer",
  );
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
  const dataset = await createDataset({ db }, owner, {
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
  await saveVersion({ db }, owner, { workspaceId, datasetId: dataset.id, publish: true });
  const made = await createPage(pages, owner, {
    workspaceId,
    name: "Con variables",
    slug: "con-variables",
    document: {
      schemaVersion: 1,
      title: "Con variables",
      datasets: { ventas: { id: dataset.id } },
      variables: {
        region: { type: "choice", label: "Región", default: "Norte", remember: true },
        modo: { type: "choice", default: "resumen", remember: true },
        suelta: { type: "text", default: null },
      },
      widgets: [
        widget("filtrado", 0, {}, [byRegion]),
        widget("detalle", 2, {
          visibleWhen: [{ kind: "variable_in", name: "modo", values: ["detalle"] }],
        }),
      ],
    },
  });
  expect(made.check.problems).toEqual([]);
  versionId = made.version.id;
  target = { workspaceId, pageId: made.page.id };
  await publishPageVersion(pages, owner, { ...target, versionId });
});

/** The real thread group (ADR 0177), already compiled: here it does not go through Next. */
const reviewer = new ShapeRunner({
  size: 1,
  memoryMb: 512,
  rowsMb: 256,
  workerOptions: COMPILED,
});
afterAll(() => reviewer.close());

afterAll(async () => {
  await t?.drop();
});

const rows = async (userId: string) =>
  (
    await t.db
      .select({ document: userPageState.document })
      .from(userPageState)
      .where(eq(userPageState.userId, userId))
  ).map((row) => row.document);

const remember = (actor: Actor, changes: Record<string, unknown>, forget: string[] = []) =>
  rememberPageVariables(pages, actor, target, { versionId, changes, forget });

const open = (search: string) =>
  loadViewerPage(pages, viewer, target, (published) =>
    resolveVariables(published, { query: new URLSearchParams(search) }),
  );

async function view(search: string) {
  const result = await open(search);
  if (result.kind !== "published") throw new Error(result.kind);
  return result;
}

describe("la página se dibuja con los valores de la dirección", () => {
  it("lo que se ve depende del valor, y lo que no se ve no viaja", async () => {
    const plain = await view("");
    expect(plain.view.widgets.map((w) => w.id)).toEqual(["filtrado"]);
    const detailed = await view("v.modo=detalle");
    expect(detailed.view.widgets.map((w) => w.id)).toEqual(["filtrado", "detalle"]);
  });

  it("cada widget dice de qué variables dependen sus datos, y el navegador no recibe más", async () => {
    const { view: shown } = await view("v.modo=detalle&v.region=Sur");
    expect(shown.widgets.map((w) => w.uses)).toEqual([["region"], []]);
    // By name, not in the order the database returns the document.
    expect(shown.variables).toEqual([
      {
        name: "modo",
        label: "modo",
        value: "detalle",
        default: "resumen",
        remember: true,
        type: "choice",
        itemType: null,
        choices: [],
      },
      {
        name: "region",
        label: "Región",
        value: "Sur",
        default: "Norte",
        remember: true,
        type: "choice",
        itemType: null,
        choices: [],
      },
      {
        name: "suelta",
        label: "suelta",
        value: null,
        default: null,
        remember: false,
        type: "text",
        itemType: null,
        choices: [],
      },
    ]);
    expect(JSON.stringify(shown)).not.toContain('"filters"');
  });

  it("un valor que no sirve abre la página con el de defecto y lo dice con la etiqueta", async () => {
    const { view: shown, variables } = await view("v.region=&v.modo=a&v.modo=b&v.secreto=x");
    expect(variables).toEqual({ region: "Norte", modo: "resumen", suelta: null });
    expect(shown.rejected).toEqual(["modo", "Región"]);
    expect(shown.unknownVariables).toBe(true);
    expect(JSON.stringify(shown)).not.toContain("secreto");
  });
});

describe("la puerta de los datos no confía en las variables del navegador", () => {
  const ask = (variables: Record<string, unknown>, widgets: string[]) =>
    openPageData(pages, viewer, target, { versionId, widgets, variables });

  it("con el valor que muestra un widget, se pueden pedir sus datos", async () => {
    const opened = await ask({ modo: "detalle", region: "Sur" }, ["detalle", "filtrado"]);
    expect(opened.page.variables).toEqual({ region: "Sur", modo: "detalle", suelta: null });
  });

  it("sin ese valor, el widget oculto no se puede pedir", async () => {
    await expect(ask({ modo: "resumen" }, ["detalle"])).rejects.toMatchObject({
      code: "validation_failed",
      details: { reason: "unknown_widget" },
    });
  });

  it("a quien calcula los datos solo le llegan variables declaradas y con su tipo", async () => {
    let seen: unknown;
    const parts = await servePageData(
      pages,
      viewer,
      target,
      {
        versionId,
        widgets: ["filtrado"],
        variables: { region: { sql: "1=1" }, modo: 7, otra: "x", __proto__: "x" },
      },
      async function* (opened) {
        seen = opened.page.variables;
        yield* [];
      },
    );
    for await (const _ of parts);
    expect(seen).toEqual({ region: "Norte", modo: "resumen", suelta: null });
  });

  it("una petición sin variables, o con algo que no es un objeto, vale los de la página", async () => {
    const without = await openPageData(pages, viewer, target, { versionId, widgets: [] });
    const odd = await ask(null as never, []);
    expect([without.page.variables, odd.page.variables]).toEqual([
      { region: "Norte", modo: "resumen", suelta: null },
      { region: "Norte", modo: "resumen", suelta: null },
    ]);
  });
});

describe("la preferencia de cada persona", () => {
  beforeEach(async () => {
    await t.db.delete(userPageState);
  });

  it("cada persona recuerda lo suyo y nadie lee lo de otra", async () => {
    await remember(viewer, { region: "Sur" });
    expect(await readPagePreference(t.db, viewer, target)).toEqual({ region: "Sur" });
    expect(await readPagePreference(t.db, owner, target)).toBeNull();
  });

  it("solo se guardan las variables que la página recuerda, y «nada elegido» también", async () => {
    await remember(viewer, { region: null, suelta: "x", inventada: "y" });
    expect(await readPagePreference(t.db, viewer, target)).toEqual({ region: null });
  });

  it("un valor que no calza rechaza el pedido entero, sin escribir", async () => {
    await remember(viewer, { region: "Sur" });
    await expect(remember(viewer, { modo: "detalle", region: 7 })).rejects.toMatchObject({
      code: "validation_failed",
      details: { reason: "invalid_variable_value", name: "region" },
    });
    expect(await readPagePreference(t.db, viewer, target)).toEqual({ region: "Sur" });
  });

  it("olvidar quita solo lo nombrado", async () => {
    await remember(viewer, { region: "Sur", modo: "detalle" });
    await remember(viewer, {}, ["region"]);
    expect(await readPagePreference(t.db, viewer, target)).toEqual({ modo: "detalle" });
  });

  it("lo guardado de una variable que la página ya no recuerda sale al guardar de nuevo", async () => {
    await remember(viewer, { region: "Sur" });
    await t.db.update(userPageState).set({
      schemaVersion: 1,
      document: { schemaVersion: 1, variables: { region: "Sur", vieja: 1 } },
    });
    await remember(viewer, { modo: "detalle" });
    expect(await readPagePreference(t.db, viewer, target)).toEqual({
      region: "Sur",
      modo: "detalle",
    });
  });

  it("a period up to today is kept next to what was remembered before there was one", async () => {
    const { page, version, check } = await createPage(pages, owner, {
      workspaceId: target.workspaceId,
      name: "Con fechas",
      slug: "con-fechas",
      document: {
        ...emptyPageDocument("Con fechas"),
        variables: {
          region: { type: "text", default: null, remember: true },
          dias: { type: "date_range", default: null, remember: true },
        },
      },
    });
    expect(check.problems).toEqual([]);
    const dated = { workspaceId: target.workspaceId, pageId: page.id };
    await publishPageVersion(pages, owner, { ...dated, versionId: version.id });
    const keep = (changes: Record<string, unknown>) =>
      rememberPageVariables(pages, viewer, dated, { versionId: version.id, changes, forget: [] });
    await keep({ region: "Sur" });
    await t.db
      .update(userPageState)
      .set({ schemaVersion: 1, document: { schemaVersion: 1, variables: { region: "Sur" } } })
      .where(eq(userPageState.pageId, page.id));
    const dias = { kind: "relative", preset: "month_to_date", days: null, previous: false };
    await keep({ dias });
    expect(await readPagePreference(t.db, viewer, dated)).toEqual({ region: "Sur", dias });
  });

  it("lo escrito por una versión más nueva no se pisa, y la página abre igual", async () => {
    await remember(viewer, { region: "Sur" });
    const schemaVersion = pageStateDocument.currentVersion + 1;
    const newer = { schemaVersion, otraForma: true };
    await t.db.update(userPageState).set({ schemaVersion, document: newer });
    expect(await readPagePreference(t.db, viewer, target)).toBeNull();
    await expect(remember(viewer, { region: "Este" })).rejects.toMatchObject({
      details: { reason: "newer_version" },
    });
    expect(await rows(viewer.userId)).toEqual([newer]);
  });

  it("quien no ve la página, o dibuja una versión que ya no es la publicada, no escribe", async () => {
    const stranger = { ...viewer, workspaceId: "0195f3a0-7c1e-7a10-8b2c-4d5e6f708192" };
    await expect(remember(stranger, { region: "Sur" })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(
      rememberPageVariables(pages, viewer, target, {
        versionId: "0195f3a0-7c1e-7a10-8b2c-4d5e6f708192",
        changes: { region: "Sur" },
        forget: [],
      }),
    ).rejects.toMatchObject({ code: "conflict", details: { reason: "stale_page_version" } });
    expect(await rows(viewer.userId)).toEqual([]);
  });

  it("dos guardados a la vez de la misma persona no se pierden entre sí", async () => {
    await remember(viewer, {});
    // The barrier: another session has the row locked until the two writes wait.
    const holder = await t.db.$client.connect();
    try {
      await holder.query("begin");
      await holder.query("select 1 from user_page_state for update");
      const both = Promise.all([
        remember(viewer, { region: "Sur" }),
        remember(viewer, { modo: "detalle" }),
      ]);
      await vi.waitFor(
        async () => {
          // Inside a transaction, `pg_stat_activity` is a snapshot: it has to be asked again.
          await holder.query("select pg_stat_clear_snapshot()");
          const waiting = await holder.query<{ n: number }>(
            "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
          );
          expect(waiting.rows[0]?.n).toBe(2);
        },
        { interval: 20 },
      );
      await holder.query("commit");
      await both;
    } finally {
      holder.release();
    }
    expect(await readPagePreference(t.db, viewer, target)).toEqual({
      region: "Sur",
      modo: "detalle",
    });
  });
});
