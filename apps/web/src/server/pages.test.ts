/**
 * Pages through the API (task 5 of F2, ADR 0159): create, validate, publish and go back, what a
 * broken reference prevents, what each one receives and two changes at once.
 *
 * The real routes are called, with a test database. The session, the configuration, the database
 * and the widget type registry are replaced (the fake ones of the contract: the product has none
 * yet).
 */

import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createMemorySqlConnector, createSampleSource } from "@mixto/connectors/testing";
import {
  type Actor,
  type AppConfig,
  loadConfig,
  OWNER_ROLE,
  PAGE_SLUG_PATTERN,
  type PageIcon,
  plainColumn,
  uuidv7,
} from "@mixto/core";
import {
  auditLog,
  connection,
  type Database,
  dataset,
  group,
  page,
  pageVersion,
  user,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { mockRegistry } from "@mixto/widgets/testing";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { callRoute, discoverRoutes, type Ids } from "@/app/api/test-permisos-mundo";
import { RECIPES, recipesOf } from "@/app/api/test-permisos-recetas";
import {
  createDataset,
  type DatasetDeps,
  deleteDataset,
  openDraft,
  saveDraft,
  saveVersion,
} from "./datasets";
import { findPageIdBySlug } from "./page-viewer";
import {
  createPage,
  deletePage,
  listDeletedPages,
  listPages,
  type PageDeps,
  PUBLISH_REVIEW_ATTEMPTS,
  pageDatasetUsages,
  publishPageVersion,
  renamePage,
  restorePage,
  savePageVersion,
  validatePageDraft,
} from "./pages";
import { ShapeRunner } from "./shape-runner";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);

const state = vi.hoisted(
  (): {
    userId: string | null;
    db: Database | null;
    config: AppConfig | null;
    /** If not `null`, the check the routes use instead of the test group. */
    reviewer: PageDeps["reviewer"] | null;
  } => ({
    userId: null,
    db: null,
    config: null,
    reviewer: null,
  }),
);
const registry = mockRegistry();

vi.mock("@/server/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/config")>()),
  getConfig: () => {
    if (!state.config) throw new Error("La configuración de la prueba todavía no está");
    return state.config;
  },
  servedOverHttps: () => false,
}));
vi.mock("@/server/db", () => ({
  getDb: () => {
    if (!state.db) throw new Error("La base de la prueba todavía no está");
    return state.db;
  },
}));
vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  getSession: async () =>
    state.userId === null
      ? null
      : {
          user: { id: state.userId, email: "", name: "", locale: null, image: null },
          session: { id: uuidv7(), expiresAt: new Date(8.64e15) },
        },
}));
vi.mock("@/server/page-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/page-api")>()),
  getPageDeps: (): PageDeps => {
    if (!state.db) throw new Error("La base de la prueba todavía no está");
    return { db: state.db, widgets: registry, reviewer: state.reviewer ?? reviewer };
  },
}));

const pagesRoute = await import("@/app/api/w/[slug]/pages/route");
const validateRoute = await import("@/app/api/w/[slug]/pages/validate/route");
const pageRoute = await import("@/app/api/w/[slug]/pages/[pageId]/route");
const versionsRoute = await import("@/app/api/w/[slug]/pages/[pageId]/versions/route");
const versionRoute = await import("@/app/api/w/[slug]/pages/[pageId]/versions/[versionId]/route");
const publishRoute = await import(
  "@/app/api/w/[slug]/pages/[pageId]/versions/[versionId]/publish/route"
);

let t: TestDatabase;
let db: Database;
let slug: string;
let workspaceId: string;
let owner: Actor;
let editor: Actor;
let viewer: Actor;
let datasetId: string;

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
  state.db = db;
  state.config = loadConfig({
    DATABASE_URL: t.url,
    APP_URL: "http://mixto.test",
    AUTH_SECRET: randomBytes(32).toString("base64url"),
    TICK_SECRET: randomBytes(32).toString("base64url"),
    MASTER_KEY: `prueba-${uuidv7().slice(-8)}:${randomBytes(32).toString("base64")}`,
    FILES_DIR: join(tmpdir(), "mixto-paginas-sin-archivos"),
    LOG_LEVEL: "error",
  });
});
afterAll(async () => {
  state.db = null;
  await t?.drop();
});

const datasetDeps = (): DatasetDeps => ({ db, usageProviders: [pageDatasetUsages] });

async function publishedDataset(space: string, actor: Actor): Promise<string> {
  const [c] = await db
    .insert(connection)
    .values({
      workspaceId: space,
      name: `Fuente ${uuidv7()}`,
      connectorId: createMemorySqlConnector([createSampleSource()]).manifest.id,
      settingsVersion: 1,
      config: {},
    })
    .returning();
  if (!c) throw new Error("no connection");
  const created = await createDataset(datasetDeps(), actor, {
    workspaceId: space,
    connectionId: c.id,
    name: `Ventas ${uuidv7().slice(-6)}`,
    query: "select 1",
    definition: {
      parameters: [],
      columns: [plainColumn("venta", "decimal"), plainColumn("tienda", "text")],
      references: [],
      summaryOf: null,
    },
  });
  await saveVersion(datasetDeps(), actor, {
    workspaceId: space,
    datasetId: created.id,
    publish: true,
  });
  return created.id;
}

async function person(space: string, role: string): Promise<Actor> {
  const user = await insertUser(db, `${role}-${uuidv7()}@ejemplo.test`, role);
  return addMember(db, space, user.id, role);
}

beforeEach(async () => {
  slug = `ws-${uuidv7().slice(-10)}`;
  workspaceId = await insertWorkspace(db, slug, "XTS");
  owner = await person(workspaceId, OWNER_ROLE);
  editor = await person(workspaceId, "editor");
  viewer = await person(workspaceId, "viewer");
  datasetId = await publishedDataset(workspaceId, owner);
});

const box = { x: 0, y: 0, w: 12, h: 2 };

interface DocumentChange {
  title?: string;
  dataset?: string;
  column?: string;
  variable?: string;
}

/** A card over the dataset, with a filter by a variable. */
function document({ title = "Ventas", column = "venta", ...change }: DocumentChange = {}) {
  return {
    schemaVersion: 1,
    title,
    datasets: { ventas: { id: change.dataset ?? datasetId } },
    variables: { local: { type: "text", default: null } },
    widgets: [
      {
        id: "w1",
        type: "kpi-card",
        typeVersion: 1,
        layout: { phone: box, tablet: box, desktop: box },
        options: { format: "currency" },
        data: {
          dataset: "ventas",
          params: {},
          shape: {
            filters: [
              {
                field: "tienda",
                op: "eq",
                value: { kind: "variable", name: change.variable ?? "local" },
              },
            ],
            measures: [{ name: "total", agg: "sum", field: column }],
          },
          slots: { value: ["total"] },
        },
      },
    ],
  };
}

type Handler = (
  request: Request,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response>;

async function call(
  actor: Actor,
  handler: unknown,
  params: Record<string, string> = {},
  body?: unknown,
  signal?: AbortSignal,
) {
  state.userId = actor.userId;
  const request = new Request("http://mixto.test/api", {
    method: body === undefined ? "GET" : "POST",
    ...(signal === undefined ? {} : { signal }),
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });
  const response = await (handler as Handler)(request, {
    params: Promise.resolve({ slug, ...params }),
  });
  const text = await response.text();
  return { status: response.status, text, json: JSON.parse(text) };
}

const publish = (actor: Actor, pageId: string, versionId: string) =>
  call(actor, publishRoute.POST, { pageId, versionId }, {});

const create = (actor: Actor, doc: unknown, address = `pagina-${uuidv7()}`) =>
  call(actor, pagesRoute.POST, {}, { name: "Tablero", slug: address, document: doc });

const auditOf = async (pageId: string, action: string) =>
  db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entityId, pageId), eq(auditLog.action, action)))
    .orderBy(asc(auditLog.at), asc(auditLog.id));

describe("las páginas por API", () => {
  it("crear, validar, publicar y volver a una versión anterior", async () => {
    const checked = await call(editor, validateRoute.POST, {}, { document: document() });
    expect(checked.json).toMatchObject({ valid: true, publishable: true, problems: [] });

    const created = await create(editor, document({ title: "Primera" }), "tablero");
    expect(created.status).toBe(201);
    expect(created.json.page).toMatchObject({ slug: "tablero", published: null, latestNumber: 1 });
    const pageId: string = created.json.page.id;
    const first: string = created.json.version.id;
    // Unpublished, whoever only looks does not see it.
    expect((await call(viewer, pageRoute.GET, { pageId })).status).toBe(404);

    expect((await publish(editor, pageId, first)).json).toMatchObject({
      number: 1,
      published: true,
    });
    const second = await call(
      editor,
      versionsRoute.POST,
      { pageId },
      {
        document: document({ title: "Segunda" }),
        baseNumber: 1,
      },
    );
    expect(second.status).toBe(201);
    // Saving does not change what is published.
    expect((await call(viewer, pageRoute.GET, { pageId })).json.document.title).toBe("Primera");
    await publish(editor, pageId, second.json.version.id);
    expect((await call(viewer, pageRoute.GET, { pageId })).json.document.title).toBe("Segunda");

    expect((await publish(editor, pageId, first)).status).toBe(200);
    const read = await call(viewer, pageRoute.GET, { pageId });
    expect(read.json).toMatchObject({ published: { versionId: first, number: 1 } });
    expect(read.json.document.title).toBe("Primera");

    const published = await auditOf(pageId, "page.published");
    expect(published.map((r) => (r.after as { rollback: boolean }).rollback)).toEqual([
      false,
      false,
      true,
    ]);
    expect(await auditOf(pageId, "page.created")).toHaveLength(1);
    expect(await auditOf(pageId, "page.version_saved")).toHaveLength(1);
    // Both versions are still whole.
    const list = await call(editor, versionsRoute.GET, { pageId });
    expect(list.json.map((v: { number: number }) => v.number)).toEqual([2, 1]);
    const old = await call(editor, versionRoute.GET, { pageId, versionId: second.json.version.id });
    expect(old.json.document.title).toBe("Segunda");
  });

  it.each([
    ["un dataset", { dataset: uuidv7() }, "dataset_not_found", "/datasets/ventas/id"],
    [
      "una columna",
      { column: "no_esta" },
      "unknown_column",
      "/widgets/0/data/shape/measures/0/field",
    ],
  ])(
    "%s que no existe se guarda como borrador y no se publica",
    async (_what, change, reason, path) => {
      const doc = document(change);
      const checked = await call(editor, validateRoute.POST, {}, { document: doc });
      expect(checked.json).toMatchObject({ valid: true, publishable: false });
      expect(checked.json.problems).toContainEqual(expect.objectContaining({ reason, path }));

      const created = await create(editor, doc);
      expect(created.status).toBe(201);
      expect(created.json.check.publishable).toBe(false);
      const answer = await publish(editor, created.json.page.id, created.json.version.id);
      expect(answer.status).toBe(400);
      expect(answer.json.error.details.reason).toBe("page_not_publishable");
      expect(answer.json.error.details.problems).toContainEqual(
        expect.objectContaining({ reason, path }),
      );
      const [row] = await db.select().from(page).where(eq(page.id, created.json.page.id));
      expect(row?.publishedVersionId).toBeNull();
    },
  );

  it("una variable que la página no declara no valida: ni se guarda ni se publica", async () => {
    const doc = document({ variable: "no_declarada" });
    const expected = expect.objectContaining({
      reason: "unknown_variable",
      path: "/widgets/0/data/shape/filters/0/value/name",
    });
    const checked = await call(editor, validateRoute.POST, {}, { document: doc });
    expect(checked.json).toMatchObject({ valid: false, publishable: false });
    expect(checked.json.problems).toContainEqual(expected);
    const created = await create(editor, doc);
    expect(created.status).toBe(400);
    expect(created.json.error.details.reason).toBe("invalid_page");
    expect(created.json.error.details.problems).toContainEqual(expected);
    expect(await db.select().from(page).where(eq(page.workspaceId, workspaceId))).toEqual([]);
  });

  it("un dataset de otro espacio no existe para la página", async () => {
    const other = await insertWorkspace(db, `ot-${uuidv7().slice(-10)}`, "XTS");
    const foreign = await publishedDataset(other, await person(other, OWNER_ROLE));
    const checked = await call(
      editor,
      validateRoute.POST,
      {},
      {
        document: document({ dataset: foreign }),
      },
    );
    expect(checked.json.problems).toEqual([
      expect.objectContaining({ reason: "dataset_not_found", path: "/datasets/ventas/id" }),
    ]);
  });

  it("un grupo y una página de otro espacio no existen, y sus variables no se asoman", async () => {
    const other = await insertWorkspace(db, `ot-${uuidv7().slice(-10)}`, "XTS");
    const stranger = await person(other, OWNER_ROLE);
    const [foreignGroup] = await db
      .insert(group)
      .values({ workspaceId: other, name: "Ajeno" })
      .returning();
    const foreignPage = await createPage(deps(), stranger, {
      workspaceId: other,
      name: "Ajena",
      slug: "ajena",
      document: {
        schemaVersion: 1,
        title: "Ajena",
        datasets: {},
        variables: { suya: { type: "text", default: null } },
        widgets: [],
      },
    });
    await publishPageVersion(deps(), stranger, {
      workspaceId: other,
      pageId: foreignPage.page.id,
      versionId: foreignPage.version.id,
    });
    const doc = document();
    const widget = {
      ...doc.widgets[0],
      visibleWhen: [{ kind: "group", groups: [foreignGroup?.id] }],
      interactions: [
        {
          on: "open",
          action: "open_page",
          page: foreignPage.page.id,
          pass: { adivinada: { kind: "value", value: 1 } },
        },
      ],
    };
    const checked = await call(
      editor,
      validateRoute.POST,
      {},
      { document: { ...doc, widgets: [widget] } },
    );
    // Without `unknown_target_variable`: that would say which variables the other workspace's page
    // has.
    expect(checked.json.problems.map((p: { reason: string }) => p.reason)).toEqual([
      "unknown_group",
      "unknown_page",
    ]);
  });

  it("validar contra una página que no es del espacio responde que no existe", async () => {
    const answer = await call(
      editor,
      validateRoute.POST,
      {},
      { document: document(), pageId: uuidv7() },
    );
    expect(answer.status).toBe(404);
  });

  it("un uso que está solo en el borrador no lleva nombre para quien no edita páginas", async () => {
    const draft = await create(editor, document());
    const onlyView = { ...editor, permissions: ["query.edit", "page.view"] as const };
    const target = { workspaceId, datasetId, actor: onlyView };
    expect(await pageDatasetUsages(db, target)).toEqual([{ kind: "page", id: "", name: "" }]);
    await publish(editor, draft.json.page.id, draft.json.version.id);
    expect(await pageDatasetUsages(db, target)).toEqual([
      { kind: "page", id: draft.json.page.id, name: "Tablero" },
    ]);
  });

  it("la base y la app aceptan las mismas direcciones cortas", async () => {
    const samples = ["a", "a-1", "ventas-2026", "-a", "a-", "a--b", "A", "a_b", "a b", "ñ", ""];
    for (const sample of samples) {
      const inDatabase = await db
        .insert(page)
        .values({ workspaceId, name: "Muestra", slug: sample })
        .returning()
        .then(
          () => true,
          () => false,
        );
      expect(inDatabase, sample).toBe(PAGE_SLUG_PATTERN.test(sample));
    }
  });

  it("lo que el motor no aplica a las columnas reales se guarda y no se publica", async () => {
    const doc = document({ column: "tienda" });
    const widget = doc.widgets[0];
    if (!widget) throw new Error("sin widget");
    widget.data.shape.measures = [{ name: "total", agg: "avg", field: "tienda" }];
    const checked = await call(editor, validateRoute.POST, {}, { document: doc });
    const problem = {
      path: "/widgets/0/data/shape/measures/0/field",
      reason: "wrong_type",
      params: { name: "tienda" },
    };
    expect(checked.json).toMatchObject({ valid: true, publishable: false, problems: [problem] });
    const created = await create(editor, doc);
    expect(created.status).toBe(201);
    const refused = await publish(editor, created.json.page.id, created.json.version.id);
    expect(refused.status).toBe(400);
    expect(refused.json.error.details.problems).toEqual([problem]);
    expect(await auditOf(created.json.page.id, "page.published")).toEqual([]);
  });

  it("un tipo no instalado se guarda sin perder el widget y no se publica", async () => {
    const doc = document();
    const widget = doc.widgets[0];
    if (!widget) throw new Error("sin widget");
    widget.type = "x-acme-reloj";
    const created = await create(editor, doc);
    expect(created.status).toBe(201);
    expect(created.json.check.problems).toContainEqual(
      expect.objectContaining({ reason: "unknown_widget_type", path: "/widgets/0/type" }),
    );
    const { id } = created.json.version;
    expect((await publish(editor, created.json.page.id, id)).status).toBe(400);
    const saved = await call(editor, versionRoute.GET, {
      pageId: created.json.page.id,
      versionId: id,
    });
    expect(saved.json.document.widgets[0].type).toBe("x-acme-reloj");
  });

  it("volver a una versión revisa las referencias de hoy", async () => {
    const created = await create(editor, document({ title: "Vieja" }));
    const pageId: string = created.json.page.id;
    await publish(editor, pageId, created.json.version.id);
    const newer = await call(
      editor,
      versionsRoute.POST,
      { pageId },
      {
        document: {
          schemaVersion: 1,
          title: "Sin datos",
          datasets: {},
          variables: {},
          widgets: [],
        },
        baseNumber: 1,
      },
    );
    await publish(editor, pageId, newer.json.version.id);
    await deleteDataset(datasetDeps(), owner, { workspaceId, datasetId, confirm: true });
    const back = await publish(editor, pageId, created.json.version.id);
    expect(back.status).toBe(400);
    expect(back.json.error.details.problems).toContainEqual(
      expect.objectContaining({ reason: "dataset_not_found" }),
    );
    expect((await call(viewer, pageRoute.GET, { pageId })).json.document.title).toBe("Sin datos");
  });

  it("quien solo mira recibe la publicada y nada del borrador", async () => {
    const draftOnly = await create(editor, document({ title: "Secreta" }), "secreta");
    const created = await create(editor, document({ title: "Pública" }), "publica");
    const pageId: string = created.json.page.id;
    await publish(editor, pageId, created.json.version.id);
    await call(
      editor,
      versionsRoute.POST,
      { pageId },
      {
        document: document({ title: "Borrador reservado" }),
        note: "nota reservada",
        baseNumber: 1,
      },
    );
    const list = await call(viewer, pagesRoute.GET);
    expect(list.json).toEqual([expect.objectContaining({ id: pageId, latestNumber: null })]);
    expect(list.text).not.toContain("secreta");
    const read = await call(viewer, pageRoute.GET, { pageId });
    expect(read.json.latestNumber).toBeNull();
    expect(read.text).not.toContain("reservad");
    for (const answer of [
      await call(viewer, pageRoute.GET, { pageId: draftOnly.json.page.id }),
      await call(viewer, versionsRoute.GET, { pageId }),
      await call(viewer, versionRoute.GET, { pageId, versionId: created.json.version.id }),
      await call(viewer, validateRoute.POST, {}, { document: document() }),
      await publish(viewer, pageId, created.json.version.id),
    ]) {
      expect([403, 404]).toContain(answer.status);
      expect(answer.text).not.toMatch(/Secreta|Pública|reservad/);
    }
    expect((await call(editor, pagesRoute.GET)).json).toHaveLength(2);
  });

  it("una dirección repetida y una versión de partida vieja se rechazan con su razón", async () => {
    const created = await create(editor, document(), "repetida");
    const again = await create(editor, document(), "repetida");
    expect(again.status).toBe(409);
    expect(again.json.error.details.reason).toBe("slug_taken");
    const pageId: string = created.json.page.id;
    await call(editor, versionsRoute.POST, { pageId }, { document: document(), baseNumber: 1 });
    const stale = await call(
      editor,
      versionsRoute.POST,
      { pageId },
      {
        document: document(),
        baseNumber: 1,
      },
    );
    expect(stale.status).toBe(409);
    expect(stale.json.error.details).toMatchObject({ reason: "stale_page", latestNumber: 2 });
  });

  it("publicar sobre una versión que ya no es la última se rechaza y no publica nada", async () => {
    const { pageId, ids } = await pageWithVersions(2);
    const target = { workspaceId, pageId, versionId: ids[0] ?? "" };
    await expect(
      publishPageVersion(deps(), editor, { ...target, baseNumber: 1 }),
    ).rejects.toMatchObject({ details: { reason: "stale_page", latestNumber: 2 } });
    const [row] = await db.select().from(page).where(eq(page.id, pageId));
    expect(row?.publishedVersionId).toBeNull();
    // Going back to an old version, chosen from the list, goes without a number and is still valid.
    await expect(publishPageVersion(deps(), editor, target)).resolves.toMatchObject({ number: 1 });
  });

  it("no acepta una visibilidad que todavía no se puede hacer cumplir", async () => {
    const answer = await call(
      editor,
      pagesRoute.POST,
      {},
      {
        name: "Tablero",
        slug: "solo-grupos",
        visibility: "groups",
        document: document(),
      },
    );
    expect(answer.status).toBe(400);
    expect(answer.text).toContain("unrecognized_keys");
  });

  it("una página de casi 1 MiB entra aunque pase del tope común de un cuerpo", async () => {
    const big = {
      schemaVersion: 1,
      title: "Grande",
      datasets: {},
      variables: {},
      widgets: Array.from({ length: 52 }, (_, i) => {
        const at = { x: 0, y: i, w: 12, h: 1 };
        return {
          id: `w${i}`,
          type: "x-acme-texto",
          typeVersion: 1,
          layout: { phone: at, tablet: at, desktop: at },
          options: { text: "a".repeat(19_800) },
        };
      }),
    };
    const size = JSON.stringify(big).length;
    expect(size).toBeGreaterThan(1_000_000);
    expect(size).toBeLessThanOrEqual(1_048_576);
    expect((await create(editor, big)).status).toBe(201);
  });

  it("borrar un dataset dice qué páginas lo usan; sin page.view no llevan nombre ni id", async () => {
    const created = await create(editor, document());
    const target = { workspaceId, datasetId, actor: editor };
    expect(await pageDatasetUsages(db, target)).toEqual([
      { kind: "page", id: created.json.page.id, name: "Tablero" },
    ]);
    const blind = { ...editor, permissions: ["query.edit" as const] };
    expect(await pageDatasetUsages(db, { ...target, actor: blind })).toEqual([
      { kind: "page", id: "", name: "" },
    ]);
    await expect(
      deleteDataset(datasetDeps(), owner, { workspaceId, datasetId }),
    ).rejects.toMatchObject({ code: "conflict", details: { reason: "in_use" } });
  });
});

// ── At once ────────────────────────────────────────────────────────────────────────────

/**
 * The barrier: another transaction takes `take` and does not commit. The operations are launched,
 * it is waited until the database says `waiting` sessions wait for a lock, and only then is it
 * released (with `onRelease` before committing).
 */
async function atOnce<T>(
  take: (tx: Parameters<Parameters<Database["transaction"]>[0]>[0]) => Promise<unknown>,
  operations: (() => Promise<T>)[],
): Promise<PromiseSettledResult<T>[]> {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let taken = () => {};
  const ready = new Promise<void>((resolve) => {
    taken = resolve;
  });
  const holder = db.transaction(async (tx) => {
    await take(tx);
    taken();
    await released;
  });
  await ready;
  const running = Promise.allSettled(operations.map((run) => run()));
  try {
    await expect
      .poll(
        async () => {
          const found = await db.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_stat_activity
                where datname = current_database() and wait_event_type = 'Lock'`,
          );
          return found.rows[0]?.n;
        },
        { timeout: 15_000 },
      )
      .toBe(operations.length);
  } finally {
    release();
    await holder;
  }
  return running;
}

const deps = (): PageDeps => ({ db, widgets: registry, reviewer });

async function pageWithVersions(count: number) {
  const created = await create(editor, document({ title: "v1" }));
  const pageId: string = created.json.page.id;
  const ids: string[] = [created.json.version.id];
  for (let n = 2; n <= count; n += 1) {
    const saved = await savePageVersion(deps(), editor, {
      workspaceId,
      pageId,
      document: document({ title: `v${n}` }),
      baseNumber: n - 1,
    });
    ids.push(saved.version.id);
  }
  return { pageId, ids };
}

const holdPage = (pageId: string) => (tx: Parameters<Parameters<Database["transaction"]>[0]>[0]) =>
  tx.select().from(page).where(eq(page.id, pageId)).for("update");

/** Each publication starts from where the previous one left off, and the last is what stayed. */
async function expectChain(pageId: string, ids: readonly string[], count: number) {
  const rows = await auditOf(pageId, "page.published");
  expect(rows).toHaveLength(count);
  const steps = rows.map((r) => ({
    before: (r.before as { id: string } | null)?.id ?? null,
    after: (r.after as { versionId: string }).versionId,
  }));
  let current: string | null = null;
  const left = [...steps];
  while (left.length > 0) {
    const next = left.findIndex((s) => s.before === current);
    expect(next, JSON.stringify(steps)).toBeGreaterThanOrEqual(0);
    current = left.splice(next, 1)[0]?.after ?? null;
  }
  const [row] = await db.select().from(page).where(eq(page.id, pageId));
  expect(row?.publishedVersionId).toBe(current);
  const versions = await db
    .select()
    .from(pageVersion)
    .where(eq(pageVersion.pageId, pageId))
    .orderBy(asc(pageVersion.number));
  expect(versions.map((v) => [v.id, (v.document as { title: string }).title])).toEqual(
    ids.map((id, i) => [id, `v${i + 1}`]),
  );
}

describe("dos cambios a la vez", () => {
  it("publicar dos versiones a la vez las deja en fila y no pierde ninguna", async () => {
    const { pageId, ids } = await pageWithVersions(3);
    await publishPageVersion(deps(), editor, { workspaceId, pageId, versionId: ids[0] ?? "" });
    const results = await atOnce(
      holdPage(pageId),
      [ids[1], ids[2]].map(
        (versionId) => () =>
          publishPageVersion(deps(), editor, { workspaceId, pageId, versionId: versionId ?? "" }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    await expectChain(pageId, ids, 3);
  });

  it("volver mientras otro publica no mezcla las versiones", async () => {
    const { pageId, ids } = await pageWithVersions(3);
    for (const versionId of [ids[0], ids[1]]) {
      await publishPageVersion(deps(), editor, { workspaceId, pageId, versionId: versionId ?? "" });
    }
    const results = await atOnce(
      holdPage(pageId),
      [ids[0], ids[2]].map(
        (versionId) => () =>
          publishPageVersion(deps(), editor, { workspaceId, pageId, versionId: versionId ?? "" }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    await expectChain(pageId, ids, 4);
  });

  it("dos guardados desde la misma versión: uno entra y el otro se entera", async () => {
    const { pageId } = await pageWithVersions(1);
    const results = await atOnce(
      holdPage(pageId),
      ["una", "otra"].map(
        (title) => () =>
          savePageVersion(deps(), editor, {
            workspaceId,
            pageId,
            document: document({ title }),
            baseNumber: 1,
          }),
      ),
    );
    const failed = results.filter((r) => r.status === "rejected");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ reason: { details: { reason: "stale_page" } } });
    const versions = await db.select().from(pageVersion).where(eq(pageVersion.pageId, pageId));
    expect(versions.map((v) => v.number).sort()).toEqual([1, 2]);
  });

  it("publicar mientras se borra su dataset no publica una referencia rota", async () => {
    const { pageId, ids } = await pageWithVersions(1);
    const results = await atOnce(
      // What deleting a dataset does, without committing yet.
      (tx) => tx.delete(dataset).where(eq(dataset.id, datasetId)),
      [() => publishPageVersion(deps(), editor, { workspaceId, pageId, versionId: ids[0] ?? "" })],
    );
    expect(results[0]).toMatchObject({
      status: "rejected",
      reason: { details: { reason: "page_not_publishable" } },
    });
    const [row] = await db.select().from(page).where(eq(page.id, pageId));
    expect(row?.publishedVersionId).toBeNull();
  });

  it("borrar a quien guardó deja la versión sin autor, y borrar el espacio se la lleva", async () => {
    const { pageId, ids } = await pageWithVersions(1);
    await publishPageVersion(deps(), editor, { workspaceId, pageId, versionId: ids[0] ?? "" });
    await db.delete(user).where(eq(user.id, editor.userId));
    const [kept] = await db.select().from(pageVersion).where(eq(pageVersion.pageId, pageId));
    expect(kept?.authorId).toBeNull();
    await db.delete(workspace).where(eq(workspace.id, workspaceId));
    expect(await db.select().from(pageVersion).where(eq(pageVersion.pageId, pageId))).toEqual([]);
  });

  it("una versión guardada no se cambia ni se borra por su cuenta", async () => {
    const { pageId } = await pageWithVersions(1);
    await expect(
      db.update(pageVersion).set({ note: "otra" }).where(eq(pageVersion.pageId, pageId)),
    ).rejects.toThrow();
    await expect(db.delete(pageVersion).where(eq(pageVersion.pageId, pageId))).rejects.toThrow();
    expect(await db.select().from(pageVersion).where(eq(pageVersion.pageId, pageId))).toHaveLength(
      1,
    );
  });
});

/** The real checker, with something happening while it checks, as another session would do. */
function reviewingWhile(during: (call: number) => Promise<unknown>) {
  const owners: string[] = [];
  const pageDeps: PageDeps = {
    db,
    widgets: registry,
    reviewer: {
      review: async (job, owner, signal) => {
        owners.push(owner);
        const outcome = await reviewer.review(job, owner, signal);
        await during(owners.length);
        return outcome;
      },
    },
  };
  return { pageDeps, owners };
}

/**
 * Publishes another version of the dataset, with `venta` of that type: another session that changes
 * it.
 */
async function retype(type: "decimal" | "text") {
  const target = { workspaceId, datasetId };
  const draft = await openDraft(datasetDeps(), owner, target);
  await saveDraft(datasetDeps(), owner, {
    ...target,
    query: "select 1",
    definition: {
      parameters: [],
      columns: [plainColumn("venta", type), plainColumn("tienda", "text")],
      references: [],
      summaryOf: null,
    },
    expectedRevision: draft.revision,
  });
  await saveVersion(datasetDeps(), owner, { ...target, publish: true });
}

const publishedOf = async (pageId: string) =>
  (await db.select().from(page).where(eq(page.id, pageId)))[0]?.publishedVersionId;

describe("la revisión corre fuera de la transacción", () => {
  it("se pide a nombre de la persona, y mientras corre nadie queda esperando la página", async () => {
    const { pageId, ids } = await pageWithVersions(2);
    // While it is being checked to publish, another session takes the page row and saves.
    const { pageDeps, owners } = reviewingWhile(async (call) => {
      if (call > 1) return;
      await savePageVersion(deps(), editor, {
        workspaceId,
        pageId,
        baseNumber: 2,
        document: document({ title: "Entre medio" }),
      });
    });
    const target = { workspaceId, pageId, versionId: ids[0] ?? "" };
    await publishPageVersion(pageDeps, editor, target);
    expect(owners).toEqual([editor.userId]);
    expect(await publishedOf(pageId)).toBe(ids[0]);
  });

  it("si un dataset cambia mientras se revisa, no se publica con lo revisado antes", async () => {
    const { pageId, ids } = await pageWithVersions(1);
    const { pageDeps, owners } = reviewingWhile(async (call) => {
      if (call === 1) await retype("text");
    });
    const target = { workspaceId, pageId, versionId: ids[0] ?? "" };
    // The first check saw `venta` as decimal and had no problems; the sum no longer serves.
    await expect(publishPageVersion(pageDeps, editor, target)).rejects.toMatchObject({
      details: {
        reason: "page_not_publishable",
        problems: [expect.objectContaining({ reason: "wrong_type" })],
      },
    });
    expect(owners).toHaveLength(2);
    expect(await publishedOf(pageId)).toBeNull();
  });

  it("si no deja de cambiar, se rechaza tras las revisiones del tope y no publica", async () => {
    const { pageId, ids } = await pageWithVersions(1);
    const { pageDeps, owners } = reviewingWhile((call) =>
      retype(call % 2 === 1 ? "text" : "decimal"),
    );
    const target = { workspaceId, pageId, versionId: ids[0] ?? "" };
    await expect(publishPageVersion(pageDeps, editor, target)).rejects.toMatchObject({
      code: "conflict",
      details: { reason: "page_references_changed" },
    });
    expect(owners).toHaveLength(PUBLISH_REVIEW_ATTEMPTS);
    expect(await publishedOf(pageId)).toBeNull();
  });

  it("una revisión que no termina deja guardar y no deja publicar", async () => {
    const stuck: PageDeps = {
      db,
      widgets: registry,
      reviewer: { review: async () => ({ ok: false, limit: "time", max: 60_000 }) },
    };
    const created = await createPage(stuck, editor, {
      workspaceId,
      name: "Tablero",
      slug: `pagina-${uuidv7()}`,
      document: document(),
    });
    const problem = {
      path: "/widgets",
      reason: "review_incomplete",
      params: { limit: "time", max: 60_000 },
    };
    expect(created.check).toMatchObject({ publishable: false, problems: [problem] });
    const target = { workspaceId, pageId: created.page.id, versionId: created.version.id };
    await expect(publishPageVersion(stuck, editor, target)).rejects.toMatchObject({
      details: { reason: "page_not_publishable", problems: [problem] },
    });
    expect(await publishedOf(created.page.id)).toBeNull();
  });
});

// ── Saving without threads and cutting the request (ADR 0177, «What remains open» of the first round)
// ──

/** A group of the test's own, which is closed at the end. */
async function withRunner<T>(
  options: Partial<ConstructorParameters<typeof ShapeRunner>[0]>,
  use: (runner: ShapeRunner) => Promise<T>,
): Promise<T> {
  const runner = new ShapeRunner({
    size: 1,
    memoryMb: 512,
    rowsMb: 256,
    workerOptions: COMPILED,
    ...options,
  });
  try {
    return await use(runner);
  } finally {
    await runner.close();
  }
}

const COLUMNS_WIDE = Array.from({ length: 1000 }, (_, i) => `c${i}`);

/** A published dataset of 1,000 columns (the cap), for a check that takes long. */
async function wideDataset(): Promise<string> {
  const [c] = await db
    .insert(connection)
    .values({
      workspaceId,
      name: `Ancha ${uuidv7()}`,
      connectorId: createMemorySqlConnector([createSampleSource()]).manifest.id,
      settingsVersion: 1,
      config: {},
    })
    .returning();
  if (!c) throw new Error("no connection");
  const created = await createDataset(datasetDeps(), owner, {
    workspaceId,
    connectionId: c.id,
    name: `Ancha ${uuidv7().slice(-6)}`,
    query: "select 1",
    definition: {
      parameters: [],
      columns: COLUMNS_WIDE.map((name) => plainColumn(name, "decimal")),
      references: [],
      summaryOf: null,
    },
  });
  await saveVersion(datasetDeps(), owner, { workspaceId, datasetId: created.id, publish: true });
  return created.id;
}

/** 200 widgets (the cap) of 11 shapes ordered by a field variable of 50: seconds. */
function wideDocument(wide: string) {
  const result = {
    shape: { sort: [{ field: { kind: "variable", name: "m" }, direction: "asc" }] },
    slots: {},
  };
  const at = (i: number) => ({ x: 0, y: i * 2, w: 12, h: 2 });
  return {
    schemaVersion: 1,
    title: "Ancha",
    datasets: { ancha: { id: wide } },
    variables: {
      m: {
        type: "field",
        choices: COLUMNS_WIDE.slice(0, 50).map((field) => ({ field })),
        default: "c0",
      },
    },
    widgets: Array.from({ length: 200 }, (_, i) => ({
      id: `w${i}`,
      type: "kpi-card",
      typeVersion: 1,
      layout: { phone: at(i), tablet: at(i), desktop: at(i) },
      options: { format: "currency" },
      data: {
        dataset: "ancha",
        params: {},
        ...result,
        extra: Object.fromEntries(Array.from({ length: 10 }, (_, k) => [`e${k}`, result])),
      },
    })),
  };
}

const versionsOf = async (pageId: string) =>
  db.select().from(pageVersion).where(eq(pageVersion.pageId, pageId));

describe("guardar no se niega por falta de hilos (ADR 0159, punto 2)", () => {
  it("si el hilo no arranca, crear y guardar guardan con `review_incomplete`; validar y publicar no", async () => {
    const workerDown = {
      code: "internal",
      details: { reason: "shape_worker_failed" },
    };
    const incomplete = {
      path: "/widgets",
      reason: "review_incomplete",
      params: { limit: "unavailable", cause: "shape_worker_failed" },
    };
    await withRunner(
      { workerOptions: { execArgv: ["--import", "file:///no-existe/cargador.mjs"] } },
      async (down) => {
        const broken: PageDeps = { db, widgets: registry, reviewer: down };
        const created = await createPage(broken, editor, {
          workspaceId,
          name: "Tablero",
          slug: `pagina-${uuidv7()}`,
          document: document(),
        });
        expect(created.check).toMatchObject({ publishable: false, problems: [incomplete] });
        const saved = await savePageVersion(broken, editor, {
          workspaceId,
          pageId: created.page.id,
          baseNumber: 1,
          document: document({ title: "Otra" }),
        });
        expect(saved.check).toMatchObject({ publishable: false, problems: [incomplete] });
        expect(await versionsOf(created.page.id)).toHaveLength(2);

        // Validating says it could not check; publishing does not publish without a complete check.
        await expect(
          validatePageDraft(broken, editor, { workspaceId, document: document() }),
        ).rejects.toMatchObject(workerDown);
        const target = { workspaceId, pageId: created.page.id, versionId: saved.version.id };
        await expect(publishPageVersion(broken, editor, target)).rejects.toMatchObject(workerDown);
        expect(await publishedOf(created.page.id)).toBeNull();

        // With the group healthy, publishing checks again and publishes what is saved.
        await publishPageVersion(deps(), editor, target);
        expect(await publishedOf(created.page.id)).toBe(saved.version.id);
      },
    );
  });

  it("si el grupo no tiene lugar, se guarda igual y publicar no publica hasta que lo tenga", async () => {
    const wide = await wideDataset();
    await withRunner({ queueMax: 0 }, async (busy) => {
      const full: PageDeps = { db, widgets: registry, reviewer: busy };
      // Another person occupies the only thread with a long check.
      const stop = new AbortController();
      const long = validatePageDraft(full, owner, {
        workspaceId,
        document: wideDocument(wide),
        signal: stop.signal,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      await vi.waitFor(() => expect(busy.stats().busy).toBe(1), { timeout: 20_000 });

      const created = await createPage(full, editor, {
        workspaceId,
        name: "Tablero",
        slug: `pagina-${uuidv7()}`,
        document: document(),
      });
      expect(created.check).toMatchObject({
        publishable: false,
        problems: [
          {
            path: "/widgets",
            reason: "review_incomplete",
            params: { limit: "unavailable", cause: "shape_queue_full" },
          },
        ],
      });
      const target = { workspaceId, pageId: created.page.id, versionId: created.version.id };
      await expect(publishPageVersion(full, editor, target)).rejects.toMatchObject({
        code: "rate_limited",
        details: { reason: "shape_queue_full" },
      });
      expect(await publishedOf(created.page.id)).toBeNull();

      // The long check was still running: if it had finished earlier, this would prove nothing.
      stop.abort();
      expect(await long).toMatchObject({ code: "conflict", details: { reason: "cancelled" } });
      // The cut thread is not reused: it stays alive until it exits and counts for the cap (ADR
      // 0175). With `queueMax: 0` nobody can wait for it, so the fact is waited for: that it
      // exited.
      await vi.waitFor(() => expect(busy.stats()).toEqual({ live: 0, busy: 0, queued: 0 }), {
        timeout: 20_000,
      });
      await publishPageVersion(full, editor, target);
      expect(await publishedOf(created.page.id)).toBe(created.version.id);
    });
  }, 60_000);
});

describe("cortar la petición corta la revisión (ADR 0175)", () => {
  /**
   * A check that cuts the request as soon as it starts and goes on with the signal that reached it.
   */
  function cuttingReviewer(stop: AbortController): PageDeps["reviewer"] {
    return {
      review: (job, who, signal) => {
        stop.abort();
        return reviewer.review(job, who, signal);
      },
    };
  }
  const cancelled = { status: 409, json: { error: { details: { reason: "cancelled" } } } };

  it("cada ruta que revisa le pasa su señal: quien se va no guarda, no publica y no espera", async () => {
    const { pageId, ids } = await pageWithVersions(2);
    const routes: [string, () => Promise<Awaited<ReturnType<typeof call>>>][] = [];
    const add = (name: string, run: (signal: AbortSignal) => ReturnType<typeof call>) => {
      const stop = new AbortController();
      routes.push([
        name,
        async () => {
          state.reviewer = cuttingReviewer(stop);
          try {
            return await run(stop.signal);
          } finally {
            state.reviewer = null;
          }
        },
      ]);
    };
    add("validar", (signal) =>
      call(editor, validateRoute.POST, {}, { document: document() }, signal),
    );
    add("crear", (signal) =>
      call(
        editor,
        pagesRoute.POST,
        {},
        { name: "Cortada", slug: `pagina-${uuidv7()}`, document: document() },
        signal,
      ),
    );
    add("guardar", (signal) =>
      call(
        editor,
        versionsRoute.POST,
        { pageId },
        { document: document({ title: "Cortada" }), baseNumber: 2 },
        signal,
      ),
    );
    add("publicar", (signal) =>
      call(editor, publishRoute.POST, { pageId, versionId: ids[0] ?? "" }, {}, signal),
    );
    for (const [name, run] of routes) {
      expect({ name, ...(await run()) }).toMatchObject({ name, ...cancelled });
    }
    expect(await versionsOf(pageId)).toHaveLength(2);
    expect(await db.select().from(page).where(eq(page.workspaceId, workspaceId))).toHaveLength(1);
    expect(await publishedOf(pageId)).toBeNull();
  });

  it("cortar a mitad de la revisión al guardar suelta el hilo y no guarda", async () => {
    const wide = await wideDataset();
    await withRunner({}, async (runner) => {
      const own: PageDeps = { db, widgets: registry, reviewer: runner };
      const created = await createPage(deps(), editor, {
        workspaceId,
        name: "Ancha",
        slug: `pagina-${uuidv7()}`,
        document: document(),
      });
      const stop = new AbortController();
      const saving = savePageVersion(own, editor, {
        workspaceId,
        pageId: created.page.id,
        baseNumber: 1,
        document: wideDocument(wide),
        signal: stop.signal,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      await vi.waitFor(() => expect(runner.stats().busy).toBe(1), { timeout: 20_000 });
      stop.abort();
      expect(await saving).toMatchObject({ code: "conflict", details: { reason: "cancelled" } });
      // Releasing the slot belongs to the group (ADR 0175): here it is looked at that the check
      // receives it. Fully released: the cut thread also exited (it stays alive until it exits, ADR
      // 0175).
      await vi.waitFor(() => expect(runner.stats()).toEqual({ live: 0, busy: 0, queued: 0 }), {
        timeout: 20_000,
      });
      expect(runner.reservedBytes()).toBe(0);
      expect(await versionsOf(created.page.id)).toHaveLength(1);
    });
  }, 60_000);
});

describe("cambiar el nombre y la carpeta (ADR 0252)", () => {
  const rowOf = async (pageId: string) =>
    (await db.select().from(page).where(eq(page.id, pageId)))[0];
  const titlesOf = async (pageId: string) =>
    (await versionsOf(pageId))
      .sort((a, b) => a.number - b.number)
      .map((v) => (v.document as { title: string }).title);

  const newPage = async (title: string) => {
    const created = await createPage(deps(), editor, {
      workspaceId,
      name: "Tablero",
      slug: `pagina-${uuidv7()}`,
      document: document({ title }),
    });
    return { pageId: created.page.id, versionId: created.version.id, slug: created.page.slug };
  };

  it("el título que era el nombre lo sigue en una versión nueva; lo publicado no cambia", async () => {
    const { pageId, versionId, slug: address } = await newPage("Tablero");
    await publish(editor, pageId, versionId);
    const from = { name: "Tablero", folder: null };
    expect(
      await renamePage(deps(), editor, { workspaceId, pageId, name: " Cierre ", from }),
    ).toEqual({ retitled: true });
    expect(await rowOf(pageId)).toMatchObject({
      name: "Cierre",
      slug: address,
      publishedVersionId: versionId,
    });
    expect(await titlesOf(pageId)).toEqual(["Tablero", "Cierre"]);
    expect((await call(viewer, pageRoute.GET, { pageId })).json.document.title).toBe("Tablero");
    const [entry] = await auditOf(pageId, "page.renamed");
    expect(entry?.before).toEqual({ name: "Tablero", folder: null });
    expect(entry?.after).toMatchObject({ name: "Cierre", folder: null });
  });

  it("un título escrito aparte se queda, y la carpeta sola no guarda versión", async () => {
    const { pageId } = await newPage("Informe del mes");
    const rename = async (folder: string | null) => {
      const row = await rowOf(pageId);
      const from = { name: row?.name ?? "", folder: row?.folder ?? null };
      return renamePage(deps(), editor, { workspaceId, pageId, name: "Cierre", folder, from });
    };
    expect(await rename(null)).toEqual({ retitled: false });
    expect(await rename("Finanzas")).toEqual({ retitled: false });
    // Without changes it leaves no trace.
    expect(await rename("Finanzas")).toEqual({ retitled: false });
    expect(await rowOf(pageId)).toMatchObject({ name: "Cierre", folder: "Finanzas" });
    expect(await titlesOf(pageId)).toEqual(["Informe del mes"]);
    expect(await auditOf(pageId, "page.renamed")).toHaveLength(2);
  });

  it("el ícono se elige al crear, se cambia y se quita; sin nombrarlo, queda el que tenía", async () => {
    const created = await createPage(deps(), editor, {
      workspaceId,
      name: "Tablero",
      slug: `pagina-${uuidv7()}`,
      icon: "store",
      document: document({ title: "Tablero" }),
    });
    const pageId = created.page.id;
    expect(created.page.icon).toBe("store");
    const rename = (icon?: PageIcon | null) =>
      renamePage(deps(), editor, {
        workspaceId,
        pageId,
        name: "Tablero",
        from: { name: "Tablero", folder: null },
        ...(icon === undefined ? {} : { icon }),
      });
    await rename();
    expect(await rowOf(pageId)).toMatchObject({ icon: "store" });
    await rename("truck");
    const listed = await listPages({ db }, editor, workspaceId);
    expect(listed.find((one) => one.id === pageId)?.icon).toBe("truck");
    await rename(null);
    expect(await rowOf(pageId)).toMatchObject({ icon: null });
    const trail = await auditOf(pageId, "page.renamed");
    expect(trail.map((one) => [one.before, one.after])).toEqual(
      expect.arrayContaining([
        [expect.objectContaining({ icon: "store" }), expect.objectContaining({ icon: "truck" })],
        [expect.objectContaining({ icon: "truck" }), expect.objectContaining({ icon: null })],
      ]),
    );
    expect(trail).toHaveLength(2);
    // One that a later version of the app no longer has reads as none.
    await db.update(page).set({ icon: "gone-one" }).where(eq(page.id, pageId));
    const later = await listPages({ db }, editor, workspaceId);
    expect(later.find((one) => one.id === pageId)).not.toHaveProperty("icon");
  });

  it("quien solo mira no puede", async () => {
    const { pageId } = await newPage("Tablero");
    await expect(
      renamePage(deps(), viewer, {
        workspaceId,
        pageId,
        name: "Otro",
        from: { name: "Tablero", folder: null },
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(await rowOf(pageId)).toMatchObject({ name: "Tablero" });
  });

  it.each([
    ["el nombre", { name: "Ventas 2027", folder: null }],
    ["la carpeta", { name: "Tablero", folder: "Finanzas" }],
  ])(
    "con la lista vieja, si otra persona cambió %s, se rechaza y queda lo suyo",
    async (_what, theirs) => {
      const { pageId } = await newPage("Tablero");
      const from = { name: "Tablero", folder: null };
      await renamePage(deps(), owner, { workspaceId, pageId, ...theirs, from });
      const versions = await titlesOf(pageId);
      // Whoever did not refresh only wanted to change the folder.
      await expect(
        renamePage(deps(), editor, { workspaceId, pageId, name: "Tablero", folder: "Otra", from }),
      ).rejects.toMatchObject({ code: "conflict", details: { reason: "stale_page" } });
      expect(await rowOf(pageId)).toMatchObject(theirs);
      expect(await titlesOf(pageId)).toEqual(versions);
    },
  );

  it("si otra persona la renombra mientras se revisa, se rechaza y queda su nombre", async () => {
    const { pageId } = await newPage("Tablero");
    const from = { name: "Tablero", folder: null };
    const { pageDeps } = reviewingWhile(async (call) => {
      if (call > 1) return;
      await renamePage(deps(), owner, { workspaceId, pageId, name: "De otra persona", from });
    });
    await expect(
      renamePage(pageDeps, editor, { workspaceId, pageId, name: "Cierre", from }),
    ).rejects.toMatchObject({ code: "conflict", details: { reason: "stale_page" } });
    expect(await rowOf(pageId)).toMatchObject({ name: "De otra persona" });
    expect(await titlesOf(pageId)).toEqual(["Tablero", "De otra persona"]);
  });
});

describe("borrar y restaurar una página (ADR 0252)", () => {
  const PAGE_ROUTE = "api/w/[slug]/pages/[pageId]";
  const listed = async (actor: Actor) =>
    ((await call(actor, pagesRoute.GET)).json as { id: string }[]).map((p) => p.id);
  const store = () => ({ db });

  const publishedPage = async () => {
    const { pageId, ids } = await pageWithVersions(2);
    await publish(editor, pageId, ids[0] ?? "");
    const [row] = await db.select().from(page).where(eq(page.id, pageId));
    return { pageId, ids, address: row?.slug ?? "" };
  };

  it("borrada, ninguna ruta suya responde; restaurarla la deja como estaba", async () => {
    const { pageId, ids, address } = await publishedPage();
    const recipeIds = {
      pageId,
      pageVersionId: ids[0],
      unpublishedPageVersionId: ids[1],
      pageBaseNumber: "2",
      pageName: "Tablero",
      pageFolder: "",
    } as unknown as Ids;
    const dir = fileURLToPath(new URL(`../app/${PAGE_ROUTE}`, import.meta.url));
    // Each route and method on disk: a new one enters this round by itself.
    const calls = (await discoverRoutes(dir)).flatMap(({ route, methods }) => {
      const key = route === "" ? PAGE_ROUTE : `${PAGE_ROUTE}/${route}`;
      return [...methods].flatMap(([method, handler]) =>
        recipesOf(RECIPES[key]?.[method]).map((recipe) => ({ key, method, handler, recipe })),
      );
    });
    expect(calls.length).toBeGreaterThanOrEqual(10);

    await deletePage(store(), editor, { workspaceId, pageId });
    state.userId = owner.userId;
    for (const { key, method, handler, recipe } of calls) {
      if (key.endsWith("/restore")) continue;
      const answer = await callRoute(handler, key, method, slug, recipe.call(recipeIds));
      expect(`${method} ${key} ${answer.status}`).toBe(`${method} ${key} 404`);
    }
    expect(await listed(owner)).not.toContain(pageId);
    expect(await listed(viewer)).not.toContain(pageId);
    await expect(findPageIdBySlug(db, workspaceId, address)).rejects.toMatchObject({
      code: "not_found",
    });
    expect(await pageDatasetUsages(db, { workspaceId, datasetId, actor: owner })).toEqual([]);
    expect(await listDeletedPages(store(), editor, workspaceId)).toEqual([
      { id: pageId, name: "Tablero" },
    ]);
    await expect(listDeletedPages(store(), viewer, workspaceId)).rejects.toMatchObject({
      code: "forbidden",
    });

    expect(await restorePage(store(), editor, { workspaceId, pageId })).toEqual({ slug: address });
    expect((await call(viewer, pageRoute.GET, { pageId })).json.published).toMatchObject({
      number: 1,
    });
    expect(await versionsOf(pageId)).toHaveLength(2);
    expect(await auditOf(pageId, "page.deleted")).toHaveLength(1);
    expect(await auditOf(pageId, "page.restored")).toHaveLength(1);
    // Restoring again does nothing.
    await restorePage(store(), editor, { workspaceId, pageId });
    expect(await auditOf(pageId, "page.restored")).toHaveLength(1);
  });

  it("la dirección queda libre, y restaurar no se la quita a la que la tomó", async () => {
    const first = await create(editor, document(), "ventas");
    const pageId: string = first.json.page.id;
    await deletePage(store(), editor, { workspaceId, pageId });
    const second = await create(editor, document(), "ventas");
    expect(second.status).toBe(201);
    expect(await restorePage(store(), editor, { workspaceId, pageId })).toEqual({
      slug: "ventas-2",
    });
    expect(await findPageIdBySlug(db, workspaceId, "ventas")).toBe(second.json.page.id);
  });

  it("varias con la misma dirección se restauran a la vez, cada una con la suya", async () => {
    const ids: string[] = [];
    for (let n = 0; n < 6; n += 1) {
      const made = await create(editor, document(), "ventas");
      ids.push(made.json.page.id);
      await deletePage(store(), editor, { workspaceId, pageId: made.json.page.id });
    }
    const restored = await Promise.all(
      ids.map((pageId) => restorePage(store(), editor, { workspaceId, pageId })),
    );
    expect(restored.map((each) => each.slug).sort()).toEqual([
      "ventas",
      "ventas-2",
      "ventas-3",
      "ventas-4",
      "ventas-5",
      "ventas-6",
    ]);
  });

  it("quien solo mira no borra ni restaura", async () => {
    const { pageId } = await publishedPage();
    const target = { workspaceId, pageId };
    await expect(deletePage(store(), viewer, target)).rejects.toMatchObject({ code: "forbidden" });
    await deletePage(store(), editor, target);
    await expect(restorePage(store(), viewer, target)).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});
