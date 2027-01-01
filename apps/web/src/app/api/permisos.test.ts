/**
 * Each API route asks for its permission and does not let anyone see or touch another workspace's
 * things (ADR 0136).
 *
 * The routes are found on disk and each one, with each method, has to be declared in `permisos.ts`:
 * with the permission it asks for or, if it is public, with its reason. For each workspace route
 * the route is really called, with the app and a test database, with the request of its recipe
 * (`test-permisos-recetas.ts`), and it is required (`test-permisos-comprobar.ts`):
 *
 * - without session: 401, without data;
 * - a person from another workspace, with all permissions in theirs: 404, without data of the
 *   workspace;
 * - that same person in their workspace, with the recipe ids swapped for those of the other
 *   workspace
 *   in every combination (one at a time, several and all together): it does not answer well or bring data from the
 *   other; and without changing anything, it answers well (so it is known the rejection came from the crossed id),
 *   it also brings nothing from the other and changes nothing saved of the other;
 * - a person of the workspace without the declared permission (with all the others): 403;
 * - a person of the workspace with only that permission: what the recipe says;
 * - no rejected request changes what is saved in the workspace.
 *
 * A read, and every recipe that names no id, also says whether its response brings something of its
 * workspace (`shows`) or why not (`showsNothing`): without that the declaration goes red.
 *
 * Each test builds its own world: it does not depend on order or on another test, and none waits
 * for a clock deadline. The check itself is tested with made-up routes that break each rule.
 *
 * What is replaced in the app (everything else is real): the reading of the session (it has its
 * tests in `server/auth/`), the configuration and the database (the test ones), the connectors
 * network (it resolves the test source name) and the permission list of a test role (`findActor`,
 * while the custom roles of F4 do not exist).
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createFilesConnector } from "@mixto/connector-files";
import { createConnectorRegistry } from "@mixto/connectors";
import { createMemorySqlConnector, createSampleSource } from "@mixto/connectors/testing";
import { type AppConfig, AppError, assertCan, loadConfig, uuidv7 } from "@mixto/core";
import { type Database, dataset, datasetVersion } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { handleApi, respond } from "@/server/api";
import type { CurrentSession } from "@/server/auth";
import { localRunsIdle } from "@/server/query-jobs";
import { shapeRunner } from "@/server/shape-runner";
import { KNOWN_GAPS, PUBLIC_ROUTES, ROUTE_PERMISSIONS, type RouteNeed } from "./permisos";
import {
  type CheckTarget,
  checkRoute,
  closingSets,
  crossingsOf,
  type Declarations,
  declarationProblems,
} from "./test-permisos-comprobar";
import {
  createResourceTestConnector,
  discoverRoutes,
  type FoundRoute,
  type HarnessState,
  type RouteHandler,
} from "./test-permisos-mundo";
import { RECIPES, type Recipe, recipesOf } from "./test-permisos-recetas";

const state = vi.hoisted((): HarnessState & { config: AppConfig | null; db: Database | null } => ({
  userId: null,
  roles: new Map(),
  config: null,
  db: null,
}));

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
  getSession: async (): Promise<CurrentSession | null> =>
    state.userId === null
      ? null
      : {
          user: { id: state.userId, email: "", name: "", locale: null, image: null },
          session: { id: uuidv7(), expiresAt: new Date(8.64e15) },
        },
}));
vi.mock("@mixto/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@mixto/db")>();
  return {
    ...real,
    // A test role brings the permission list of its case; the factory ones, their own. A service
    // that read the member by another path would leave the person without permissions: it would go
    // red, not green.
    findActor: async (...args: Parameters<typeof real.findActor>) => {
      const found = await real.findActor(...args);
      const granted = found ? state.roles.get(found.role) : undefined;
      return found && granted ? Object.freeze({ ...found, permissions: granted }) : found;
    },
  };
});
vi.mock("@/server/connector-network", async (importOriginal) => {
  const testing = await import("@mixto/connectors/testing");
  const network = testing.createTestContext({
    hosts: { [testing.SAMPLE_HOST]: testing.SAMPLE_ADDRESS },
  }).network;
  return {
    ...(await importOriginal<typeof import("@/server/connector-network")>()),
    getConnectorNetwork: () => network,
  };
});
// Publicar una página la revisa en un hilo: aquí arranca ya compilado (ADR 0263).
const COMPILED = await vi.hoisted(async () => {
  const { compiledWorker, SHAPE_WORKER } = await import("@/server/testing/compiled-worker");
  return compiledWorker(SHAPE_WORKER);
});
vi.mock("@/server/shape-runner", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/shape-runner")>();
  let shared: InstanceType<typeof real.ShapeRunner> | undefined;
  return {
    ...real,
    shapeRunner: () => {
      shared ??= new real.ShapeRunner({
        size: 1,
        memoryMb: 512,
        rowsMb: 256,
        workerOptions: COMPILED,
      });
      return shared;
    },
  };
});

/** What the app keeps once per process; the test builds it and releases it. */
const holder = globalThis as typeof globalThis & {
  __mixtoConnectorRegistry?: unknown;
  __mixtoCache?: unknown;
  __mixtoFiles?: unknown;
  __mixtoMaterialization?: { close(): Promise<void> };
  __mixtoSecurityLog?: unknown;
};
function forgetProcessState(): void {
  delete holder.__mixtoConnectorRegistry;
  delete holder.__mixtoCache;
  delete holder.__mixtoFiles;
  delete holder.__mixtoMaterialization;
  delete holder.__mixtoSecurityLog;
}

const APP_DIR = fileURLToPath(new URL("..", import.meta.url));
const routes = await discoverRoutes(APP_DIR);
const DECLARED: Declarations = {
  permissions: ROUTE_PERMISSIONS,
  publics: PUBLIC_ROUTES,
  recipes: RECIPES,
  gaps: KNOWN_GAPS,
};

let t: TestDatabase;
let filesDir: string;

beforeAll(async () => {
  forgetProcessState();
  t = await createTestDatabase();
  filesDir = await mkdtemp(join(tmpdir(), "mixto-permisos-"));
  state.db = t.db;
  state.config = loadConfig({
    DATABASE_URL: t.url,
    DATABASE_POOL_MAX: "2",
    MATERIALIZATION_POOL_MAX: "2",
    MATERIALIZATION_POOL_MAX_PER_SPACE: "1",
    APP_URL: "http://mixto.test",
    AUTH_SECRET: randomBytes(32).toString("base64url"),
    TICK_SECRET: randomBytes(32).toString("base64url"),
    MASTER_KEY: `prueba-${uuidv7().slice(-8)}:${randomBytes(32).toString("base64")}`,
    FILES_DIR: filesDir,
    LOG_LEVEL: "error",
  });
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([createSampleSource()]));
  registry.register(createFilesConnector());
  registry.register(createResourceTestConnector());
  holder.__mixtoConnectorRegistry = registry;
});

afterEach(async () => {
  // Long queries keep running in the process after responding: none is left for the next one.
  await localRunsIdle();
  state.userId = null;
});

afterAll(async () => {
  await localRunsIdle();
  await shapeRunner().close();
  await holder.__mixtoMaterialization?.close();
  forgetProcessState();
  state.db = null;
  state.config = null;
  await t?.drop();
  if (filesDir) await rm(filesDir, { recursive: true, force: true });
});

const check = (target: CheckTarget) => {
  if (!state.db) throw new Error("La base de la prueba todavía no está");
  return checkRoute(state.db, state, target);
};

// ── The declaration ────────────────────────────────────────────────────────────────────

describe("la declaración de permisos", () => {
  it("cada ruta y cada método del disco está declarado una vez, y las públicas dicen por qué", () => {
    expect(declarationProblems(routes, DECLARED)).toEqual([]);
    // The routes are really read: the workspace ones and the public ones.
    expect(routes.some((r) => r.route === "api/w/[slug]/datasets")).toBe(true);
    expect(routes.some((r) => r.route === "api/health")).toBe(true);
  });

  const handler: RouteHandler = async () => new Response(null, { status: 204 });
  const found = (route: string): FoundRoute => ({ route, methods: new Map([["GET", handler]]) });
  const recipe: Recipe = {
    call: () => ({}),
    ok: 200,
    showsNothing: "Una receta inventada: no lee nada de ningún espacio.",
  };
  const need: RouteNeed = { anyOf: [["query.edit"]] };
  const none: Declarations = { permissions: {}, publics: {}, recipes: {}, gaps: {} };

  it("una ruta nueva sin declarar da rojo y dice cuál", () => {
    expect(declarationProblems([found("api/w/[slug]/nueva")], none)).toEqual([
      "GET /api/w/[slug]/nueva: no está declarada en permisos.ts",
    ]);
  });

  it("un método nuevo de una ruta ya declarada también", () => {
    const route: FoundRoute = {
      route: "api/w/[slug]/nueva",
      methods: new Map([
        ["GET", handler],
        ["DELETE", handler],
      ]),
    };
    const declared: Declarations = {
      ...none,
      permissions: { "api/w/[slug]/nueva": { GET: need } },
      recipes: { "api/w/[slug]/nueva": { GET: recipe } },
    };
    expect(declarationProblems([route], declared)).toEqual([
      "DELETE /api/w/[slug]/nueva: no está declarada en permisos.ts",
    ]);
  });

  it("una pública sin razón da rojo, y una del espacio no puede ser pública", () => {
    const declared: Declarations = {
      ...none,
      publics: { "api/abierta": { GET: "" }, "api/w/[slug]/abierta": { GET: "a".repeat(40) } },
    };
    expect(
      declarationProblems([found("api/abierta"), found("api/w/[slug]/abierta")], declared),
    ).toEqual([
      "GET /api/abierta: es pública sin su razón",
      "/api/w/[slug]/abierta: es del espacio y no puede ser pública",
    ]);
  });

  it("una declarada sin permiso, sin receta, en las dos listas o que ya no existe da rojo", () => {
    const declared: Declarations = {
      ...none,
      permissions: {
        "api/w/[slug]/a": { GET: { anyOf: [] } },
        "api/w/[slug]/b": { GET: need },
        "api/w/[slug]/vieja": { GET: need },
      },
      publics: { "api/w/[slug]/b": { GET: "una razón con largo suficiente" } },
      recipes: {
        "api/w/[slug]/a": { GET: recipe },
        "api/w/[slug]/b": { GET: recipe },
        "api/w/[slug]/vieja": { GET: recipe },
      },
    };
    expect(
      declarationProblems([found("api/w/[slug]/a"), found("api/w/[slug]/b")], declared),
    ).toEqual([
      "GET /api/w/[slug]/b: está a la vez entre las del espacio y las públicas",
      "GET /api/w/[slug]/a: no dice qué permiso pide",
      "GET /api/w/[slug]/vieja: está declarada pero la ruta no lo exporta",
      "/api/w/[slug]/b: es del espacio y no puede ser pública",
    ]);
    expect(
      declarationProblems([found("api/w/[slug]/c")], {
        ...none,
        permissions: { "api/w/[slug]/c": { GET: need } },
      }),
    ).toEqual(["GET /api/w/[slug]/c: falta su receta en test-permisos-recetas.ts"]);
    // A list of forms with none is not a recipe either.
    expect(
      declarationProblems([found("api/w/[slug]/c")], {
        ...none,
        permissions: { "api/w/[slug]/c": { GET: need } },
        recipes: { "api/w/[slug]/c": { GET: [] } },
      }),
    ).toEqual(["GET /api/w/[slug]/c: falta su receta en test-permisos-recetas.ts"]);
  });

  it("una lectura, o una receta sin ids, que no dice si muestra lo de su espacio da rojo", () => {
    // Without an id to cross, the only thing that proves the filter is that the response brings its
    // own: a list of something the world does not build answers empty in both workspaces and would
    // pass green.
    const silent: Recipe = { call: () => ({}), ok: 200 };
    const withId: Recipe = { call: (ids) => ({ params: { datasetId: ids.datasetId } }), ok: 200 };
    const route = (method: "GET" | "POST"): FoundRoute => ({
      route: "api/w/[slug]/lista",
      methods: new Map([[method, handler]]),
    });
    const on = <T>(method: "GET" | "POST", value: T): Partial<Record<"GET" | "POST", T>> =>
      method === "GET" ? { GET: value } : { POST: value };
    const problemsOf = (method: "GET" | "POST", entry: Recipe) =>
      declarationProblems([route(method)], {
        ...none,
        permissions: { "api/w/[slug]/lista": on(method, need) },
        recipes: { "api/w/[slug]/lista": on(method, entry) },
      });
    const missing =
      "su receta no dice si la respuesta trae lo de su espacio (shows) ni por qué no (showsNothing)";
    expect(problemsOf("GET", silent)).toEqual([`GET /api/w/[slug]/lista: ${missing}`]);
    // A read with an id too: what it lists below that id may not be in the world.
    expect(problemsOf("GET", withId)).toEqual([`GET /api/w/[slug]/lista: ${missing}`]);
    expect(problemsOf("POST", silent)).toEqual([`POST /api/w/[slug]/lista: ${missing}`]);
    // A write that names an id is crossed by that id: not needed.
    expect(problemsOf("POST", withId)).toEqual([]);
    expect(problemsOf("GET", { ...silent, shows: "always" })).toEqual([]);
    expect(problemsOf("GET", { ...silent, shows: "owner" })).toEqual([]);
    expect(problemsOf("GET", recipe)).toEqual([]);
    expect(problemsOf("GET", { ...silent, showsNothing: "porque sí" })).toEqual([
      "GET /api/w/[slug]/lista: su receta dice que no muestra nada de su espacio (showsNothing) sin decir por qué",
    ]);
    expect(problemsOf("GET", { ...recipe, shows: "always" })).toEqual([
      "GET /api/w/[slug]/lista: su receta dice a la vez que muestra lo de su espacio (shows) y que no (showsNothing)",
    ]);
    // Each request form says its own thing.
    expect(
      declarationProblems([route("GET")], {
        ...none,
        permissions: { "api/w/[slug]/lista": { GET: need } },
        recipes: { "api/w/[slug]/lista": { GET: [recipe, { ...silent, form: "otra" }] } },
      }),
    ).toEqual([`GET /api/w/[slug]/lista (otra): ${missing}`]);
    // And one that says what a form needs names a form there is (ADR 0393).
    expect(
      declarationProblems([route("GET")], {
        ...none,
        permissions: {
          "api/w/[slug]/lista": { GET: { ...need, forms: { otra: need, ninguna: need } } },
        },
        recipes: { "api/w/[slug]/lista": { GET: [recipe, { ...recipe, form: "otra" }] } },
      }),
    ).toEqual(["GET /api/w/[slug]/lista: dice qué pide «ninguna», y ninguna receta se llama así"]);
  });

  it("los ids se cruzan en toda combinación: de a uno, de a varios y todos juntos", () => {
    expect(crossingsOf([])).toEqual([]);
    expect(crossingsOf(["datasetId"])).toEqual([{ keys: ["datasetId"], name: "datasetId" }]);
    expect(crossingsOf(["datasetId", "versionId"]).map((c) => c.name)).toEqual([
      "datasetId",
      "versionId",
      "todos los ids",
    ]);
    expect(
      crossingsOf(["datasetId", "versionId", "unpublishedVersionId"]).map((c) => c.name),
    ).toEqual([
      "datasetId",
      "versionId",
      "unpublishedVersionId",
      "datasetId y versionId",
      "datasetId y unpublishedVersionId",
      "versionId y unpublishedVersionId",
      "todos los ids",
    ]);
  });

  it("sin un permiso de cada camino se cierran todos los caminos", () => {
    expect(closingSets({ anyOf: [["query.edit"]] })).toEqual([["query.edit"]]);
    expect(closingSets({ anyOf: [["audit.view"], ["query.edit"]] })).toEqual([
      ["audit.view", "query.edit"],
    ]);
    expect(closingSets({ anyOf: [["query.edit", "connection.manage"]] })).toEqual([
      ["query.edit"],
      ["connection.manage"],
    ]);
  });
});

// ── The check finds what is missing ────────────────────────────────────────────────────

/**
 * Each test that calls a route builds two workspaces with the real database: with the whole suite
 * at once it takes longer than the five-second cap of vitest, like the other database tests that
 * build a lot. Nothing in the test waits for a deadline: the cap only cuts one that hangs.
 */
const WORLD_TIMEOUT = 30_000;

/**
 * Made-up routes that are never on disk: each breaks a rule, and the check has to say which route
 * and what is missing. If it stopped seeing it, the test of the real routes would prove nothing.
 */
describe("la comprobación da rojo con una ruta que se salta una regla", {
  timeout: WORLD_TIMEOUT,
}, () => {
  const ROUTE = "api/w/[slug]/datasets/[datasetId]/prueba";
  type Params = { params: Promise<Record<string, string>> };
  const names = z.object({ names: z.array(z.string()) });
  const recipe: Recipe = {
    call: (ids) => ({ params: { datasetId: ids.datasetId } }),
    ok: 200,
  };
  const need: RouteNeed = { anyOf: [["query.edit"]] };

  /** Reads the name of a dataset; `askPermission` and `filterWorkspace` are what is forgotten. */
  const datasetName =
    (rules: {
      askPermission: boolean;
      filterWorkspace: boolean;
      answerEmpty?: boolean;
    }): RouteHandler =>
    async (request: Request, { params }: Params) => {
      const { slug, datasetId = "" } = await params;
      return handleApi(request, slug ?? "", async (ctx) => {
        if (rules.askPermission) {
          assertCan(ctx.actor, "query.edit", { type: "query", workspaceId: ctx.workspaceId });
        }
        const db = state.db;
        if (!db) throw new Error("sin base");
        const rows = await db
          .select({ name: dataset.name })
          .from(dataset)
          .where(
            rules.filterWorkspace
              ? and(eq(dataset.id, datasetId), eq(dataset.workspaceId, ctx.workspaceId))
              : eq(dataset.id, datasetId),
          );
        // Like the real services: what is not found is 404.
        if (rows.length === 0) throw new AppError("not_found", "Dataset not found");
        return respond(names, { names: rules.answerEmpty ? [] : rows.map((r) => r.name) });
      });
    };

  it("la que cumple pasa: la comprobación no da rojo por nada", async () => {
    const handler = datasetName({ askPermission: true, filterWorkspace: true });
    expect(await check({ route: ROUTE, method: "GET", handler, need, recipe })).toEqual([]);
  });

  it("sin can(): dice qué ruta y que sin el permiso no la rechaza", async () => {
    const handler = datasetName({ askPermission: false, filterWorkspace: true });
    const problems = await check({ route: ROUTE, method: "GET", handler, need, recipe });
    // Answers and, as it answers, lets the name be seen: both things, and nothing more.
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(
      /^GET \/api\/w\/\[slug\]\/datasets\/\[datasetId\]\/prueba: sin query\.edit responde 200 .*, no 403$/,
    );
    expect(problems[1]).toMatch(
      /^GET \/api\/w\/\[slug\]\/datasets\/\[datasetId\]\/prueba: sin query\.edit deja ver "marca-/,
    );
  });

  it("sin filtrar por el espacio: dice qué ruta, con qué id y qué deja ver del otro", async () => {
    const handler = datasetName({ askPermission: true, filterWorkspace: false });
    const problems = await check({ route: ROUTE, method: "GET", handler, need, recipe });
    expect(problems.length).toBeGreaterThanOrEqual(2);
    expect(problems.join("\n")).toContain(
      `GET /${ROUTE}: con datasetId de otro espacio responde 200`,
    );
    expect(problems.join("\n")).toMatch(/con datasetId de otro espacio deja ver "marca-/);
  });

  it("una que declara otro permiso del que pide también da rojo", async () => {
    const handler = datasetName({ askPermission: true, filterWorkspace: true });
    const wrong: RouteNeed = { anyOf: [["connection.manage"]] };
    const problems = await check({ route: ROUTE, method: "GET", handler, need: wrong, recipe });
    expect(problems.join("\n")).toContain("sin connection.manage responde 200");
    expect(problems.join("\n")).toContain("con solo connection.manage recibe 403");
  });

  it("una lectura que responde bien pero sin nada de su espacio da rojo si la receta lo pide", async () => {
    const handler = datasetName({ askPermission: true, filterWorkspace: true, answerEmpty: true });
    expect(await check({ route: ROUTE, method: "GET", handler, need, recipe })).toEqual([]);
    const always: Recipe = { ...recipe, shows: "always" };
    const problems = await check({ route: ROUTE, method: "GET", handler, need, recipe: always });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(
      /^GET \/api\/w\/\[slug\]\/datasets\/\[datasetId\]\/prueba: la dueña en su propio espacio recibe 200 sin nada de su espacio: /,
    );
    expect(problems[1]).toContain(": con solo query.edit recibe 200 sin nada de su espacio: ");
    // With `owner` it is required only from the owner.
    const owner: Recipe = { ...recipe, shows: "owner" };
    const toOwner = await check({ route: ROUTE, method: "GET", handler, need, recipe: owner });
    expect(toOwner).toHaveLength(1);
    expect(toOwner[0]).toContain(
      ": la dueña en su propio espacio recibe 200 sin nada de su espacio: ",
    );
  });

  it("una que escribe sin filtrar por el espacio, sin nombrar ningún id, da rojo", async () => {
    // Asks for the permission and does not let anything be seen, but what it writes does not carry
    // the workspace filter: it overwrites everyone's datasets. It names no id, so the cross does
    // not see it: the snapshot of what is saved around the request that another person makes well
    // in their own workspace sees it.
    const handler: RouteHandler = async (request: Request, { params }: Params) => {
      const { slug } = await params;
      return handleApi(request, slug ?? "", async (ctx) => {
        assertCan(ctx.actor, "query.edit", { type: "query", workspaceId: ctx.workspaceId });
        const db = state.db;
        if (!db) throw new Error("sin base");
        await db.update(dataset).set({ description: "pisada" });
        return respond(names, { names: [] });
      });
    };
    const blind: Recipe = {
      call: () => ({}),
      ok: 200,
      showsNothing: "Una escritura inventada: no devuelve nada de ningún espacio.",
    };
    const target = { route: "api/w/[slug]/prueba", method: "POST", handler, need } as const;
    expect(await check({ ...target, recipe: blind })).toEqual([
      "POST /api/w/[slug]/prueba: un pedido en otro espacio cambió lo guardado de este (dataset): no filtra por el espacio",
    ]);
  });

  it("una que escribe antes de pedir el permiso da rojo: el rechazo cambió lo guardado", async () => {
    const handler: RouteHandler = async (request: Request, { params }: Params) => {
      const { slug, datasetId = "" } = await params;
      return handleApi(request, slug ?? "", async (ctx) => {
        const db = state.db;
        if (!db) throw new Error("sin base");
        const written = await db
          .update(dataset)
          .set({ description: "pisada" })
          .where(and(eq(dataset.id, datasetId), eq(dataset.workspaceId, ctx.workspaceId)))
          .returning({ id: dataset.id });
        if (written.length === 0) throw new AppError("not_found", "Dataset not found");
        assertCan(ctx.actor, "query.edit", { type: "query", workspaceId: ctx.workspaceId });
        return respond(names, { names: [] });
      });
    };
    expect(await check({ route: ROUTE, method: "PUT", handler, need, recipe })).toEqual([
      `PUT /${ROUTE}: un pedido rechazado cambió lo guardado (dataset)`,
    ]);
  });

  it("dos ids ajenos que calzan entre sí, con el padre propio, dan rojo", async () => {
    // Filters the dataset well, but reads both versions only by their id and requires of them
    // nothing more than being of the same dataset. One at a time, the foreign one does not match
    // the own one; all together, the foreign dataset is not found. Only the two foreign versions
    // with the own dataset open it.
    const handler: RouteHandler = async (request: Request, { params }: Params) => {
      const { slug, datasetId = "" } = await params;
      return handleApi(request, slug ?? "", async (ctx) => {
        assertCan(ctx.actor, "query.edit", { type: "query", workspaceId: ctx.workspaceId });
        const db = state.db;
        if (!db) throw new Error("sin base");
        const own = await db
          .select({ id: dataset.id })
          .from(dataset)
          .where(and(eq(dataset.id, datasetId), eq(dataset.workspaceId, ctx.workspaceId)));
        if (own.length === 0) throw new AppError("not_found", "Dataset not found");
        const asked = new URL(request.url).searchParams;
        const versions = await db
          .select({ datasetId: datasetVersion.datasetId, note: datasetVersion.note })
          .from(datasetVersion)
          .where(inArray(datasetVersion.id, [asked.get("from") ?? "", asked.get("to") ?? ""]));
        const [first, second] = versions;
        if (!first || !second || first.datasetId !== second.datasetId) {
          throw new AppError("not_found", "Version not found");
        }
        return respond(names, { names: versions.map((v) => v.note ?? "") });
      });
    };
    const pair: Recipe = {
      call: (ids) => ({
        params: { datasetId: ids.datasetId },
        query: { from: ids.versionId, to: ids.unpublishedVersionId },
      }),
      ok: 200,
    };
    const problems = await check({ route: ROUTE, method: "GET", handler, need, recipe: pair });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain(
      `GET /${ROUTE}: con versionId y unpublishedVersionId de otro espacio responde 200`,
    );
    expect(problems[1]).toMatch(
      /con versionId y unpublishedVersionId de otro espacio deja ver "marca-/,
    );
  });
});

// ── Each workspace route ───────────────────────────────────────────────────────────────

const targets = routes.flatMap(({ route, methods }) =>
  [...methods].flatMap(([method, handler]) => {
    const need = ROUTE_PERMISSIONS[route]?.[method];
    const recipes = recipesOf(RECIPES[route]?.[method]);
    return need
      ? recipes.map((recipe) => ({
          route,
          method,
          handler,
          need: need.forms?.[recipe.form ?? ""] ?? need,
          recipe,
        }))
      : [];
  }),
);

describe("cada ruta del espacio pide su permiso y filtra por el espacio", {
  timeout: WORLD_TIMEOUT,
}, () => {
  it.each(
    targets.map((target) => {
      const form = target.recipe.form ? ` (${target.recipe.form})` : "";
      return [`${target.method} /${target.route}${form}`, target] as const;
    }),
  )("%s", async (_name, target) => {
    const gap = KNOWN_GAPS[target.route]?.[target.method];
    const problems = await check(target);
    // A known failure is named by the start of what it says (the rest brings ids of the run):
    // exactly that one has to come out, no other and not none.
    const named = problems.map((p) => gap?.problems.find((known) => p.startsWith(known)) ?? p);
    expect(named).toEqual(gap ? [...gap.problems] : []);
  });
});
