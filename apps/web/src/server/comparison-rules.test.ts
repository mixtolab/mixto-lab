/**
 * The named comparison rules (task 7 of F2, ADR 0162): their routes, their audit, what publishing a
 * page that names them checks, their calendar as a dataset in use and two changes at once.
 *
 * The real routes are called, with a test database. The session, the configuration and the database
 * are replaced.
 */

import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemorySqlConnector, createSampleSource } from "@mixto/connectors/testing";
import {
  type Actor,
  type AppConfig,
  COMPARISON_RULES_MAX,
  type ComparisonAlignment,
  type DatasetDefinition,
  loadConfig,
  OWNER_ROLE,
  type Page,
  pageComparisonRuleNames,
  plainColumn,
  uuidv7,
} from "@mixto/core";
import { auditLog, comparisonRule, connection, type Database, page, pageVersion } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { mockRegistry } from "@mixto/widgets/testing";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  comparisonRuleDatasetUsages,
  createComparisonRule,
  deleteComparisonRule,
  updateComparisonRule,
  versionNamesRule,
} from "./comparison-rules";
import {
  createDataset,
  type DatasetDeps,
  deleteDataset,
  getDatasetUsages,
  saveVersion,
} from "./datasets";
import {
  createPage,
  deletePage,
  type PageDeps,
  pageDatasetUsages,
  publishPageVersion,
} from "./pages";
import { ShapeRunner } from "./shape-runner";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);

const state = vi.hoisted(
  (): { userId: string | null; db: Database | null; config: AppConfig | null } => ({
    userId: null,
    db: null,
    config: null,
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

const rulesRoute = await import("@/app/api/w/[slug]/comparison-rules/route");
const ruleRoute = await import("@/app/api/w/[slug]/comparison-rules/[ruleId]/route");

let t: TestDatabase;
let db: Database;
let slug: string;
let workspaceId: string;
let owner: Actor;
let editor: Actor;
let viewer: Actor;
let salesId: string;
let calendarId: string;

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
    FILES_DIR: join(tmpdir(), "mixto-reglas-sin-archivos"),
    LOG_LEVEL: "error",
  });
});
afterAll(async () => {
  state.db = null;
  await t?.drop();
});

const datasetDeps = (): DatasetDeps => ({
  db,
  usageProviders: [pageDatasetUsages, comparisonRuleDatasetUsages],
});
const deps = () => ({ db });
const pageDeps = (): PageDeps => ({ db, widgets: registry, reviewer });

async function publishedDataset(
  space: string,
  actor: Actor,
  columns: ReturnType<typeof plainColumn>[],
  parameters: DatasetDefinition["parameters"] = [],
): Promise<string> {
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
    name: `Datos ${uuidv7().slice(-8)}`,
    query: "select 1",
    definition: { parameters, columns, references: [], summaryOf: null },
  });
  await saveVersion(datasetDeps(), actor, {
    workspaceId: space,
    datasetId: created.id,
    publish: true,
  });
  return created.id;
}

const PERIOD: DatasetDefinition["parameters"][number] = {
  name: "periodo",
  label: null,
  required: false,
  type: "date_range",
  default: { kind: "relative", preset: "this_month", days: null, previous: false },
  validation: { maxDays: null },
  column: null,
};

const calendarColumns = () => [
  plainColumn("dia", "date"),
  plainColumn("contra", "date"),
  plainColumn("nota", "text"),
];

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
  // Comparing against another period asks for a date range to shift (ADR 0177).
  salesId = await publishedDataset(workspaceId, owner, [plainColumn("venta", "decimal")], [PERIOD]);
  calendarId = await publishedDataset(workspaceId, owner, calendarColumns());
});

type Handler = (
  request: Request,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response>;

async function call(
  actor: Actor,
  handler: unknown,
  method: string,
  params: Record<string, string> = {},
  body?: unknown,
) {
  state.userId = actor.userId;
  const request = new Request("http://mixto.test/api", {
    method,
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });
  const response = await (handler as Handler)(request, {
    params: Promise.resolve({ slug, ...params }),
  });
  const text = await response.text();
  return { status: response.status, json: text === "" ? null : JSON.parse(text) };
}

const calendar = (dataset = calendarId): ComparisonAlignment => ({
  kind: "calendar",
  datasetId: dataset,
  dateColumn: "dia",
  compareColumn: "contra",
});
const weeks: ComparisonAlignment = { kind: "shift", amount: 52, unit: "week" };

const create = (actor: Actor, name: string, alignment: unknown) =>
  call(actor, rulesRoute.POST, "POST", {}, { name, alignment });

const box = { x: 0, y: 0, w: 12, h: 2 };
/** A card that compares with a rule. */
function document(rule: string) {
  return {
    schemaVersion: 1,
    title: "Ventas",
    datasets: { ventas: { id: salesId } },
    variables: {},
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
          shape: { measures: [{ name: "total", agg: "sum", field: "venta" }] },
          slots: { value: ["total"] },
          compare: { against: { kind: "rule", name: rule } },
        },
      },
    ],
  };
}

const newPage = (rule: string, name = "Tablero") =>
  createPage(pageDeps(), editor, {
    workspaceId,
    name,
    slug: `pagina-${uuidv7()}`,
    document: document(rule),
  });

const auditOf = (ruleId: string) =>
  db
    .select()
    .from(auditLog)
    .where(eq(auditLog.entityId, ruleId))
    .orderBy(asc(auditLog.at), asc(auditLog.id));

describe("las reglas de comparación por API", () => {
  it("crear, listar, leer, cambiar y borrar, con su auditoría", async () => {
    const created = await create(editor, "comercial", calendar());
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ name: "comercial", revision: 1, alignment: calendar() });
    const ruleId: string = created.json.id;

    const list = await call(editor, rulesRoute.GET, "GET");
    expect(list.json.map((r: { name: string }) => r.name)).toEqual(["comercial"]);
    const changed = await call(
      editor,
      ruleRoute.PATCH,
      "PATCH",
      { ruleId },
      { alignment: weeks, baseRevision: 1 },
    );
    expect(changed.json).toMatchObject({ revision: 2, alignment: weeks });
    expect((await call(editor, ruleRoute.GET, "GET", { ruleId })).json.alignment).toEqual(weeks);
    const [stored] = await db.select().from(comparisonRule).where(eq(comparisonRule.id, ruleId));
    expect(stored).toMatchObject({ schemaVersion: 1, document: { schemaVersion: 1 } });

    expect((await call(editor, ruleRoute.DELETE, "DELETE", { ruleId })).status).toBe(204);
    expect((await call(editor, ruleRoute.GET, "GET", { ruleId })).status).toBe(404);

    const rows = await auditOf(ruleId);
    expect(rows.map((r) => r.action)).toEqual([
      "comparison_rule.created",
      "comparison_rule.updated",
      "comparison_rule.deleted",
    ]);
    expect(rows[1]).toMatchObject({
      actorId: editor.userId,
      before: { name: "comercial", alignment: calendar() },
      after: { name: "comercial", alignment: weeks },
    });
  });

  it("quien solo mira no lee ni cambia reglas, y nada cambia", async () => {
    const { json } = await create(editor, "comercial", weeks);
    const params = { ruleId: json.id as string };
    const answers = [
      await call(viewer, rulesRoute.GET, "GET"),
      await create(viewer, "otra", weeks),
      await call(viewer, ruleRoute.GET, "GET", params),
      await call(viewer, ruleRoute.PATCH, "PATCH", params, { alignment: weeks, baseRevision: 1 }),
      await call(viewer, ruleRoute.DELETE, "DELETE", params),
    ];
    expect(answers.map((a) => a.status)).toEqual([403, 403, 403, 403, 403]);
    expect(await auditOf(params.ruleId)).toHaveLength(1);
  });

  it("la regla de otro espacio no existe, ni para leerla ni para borrarla", async () => {
    const otherSpace = await insertWorkspace(db, `otro-${uuidv7().slice(-10)}`, "XTS");
    const stranger = await person(otherSpace, OWNER_ROLE);
    const foreign = await createComparisonRule(deps(), stranger, {
      workspaceId: otherSpace,
      name: "ajena",
      alignment: weeks,
    });
    const params = { ruleId: foreign.id };
    expect((await call(editor, ruleRoute.GET, "GET", params)).status).toBe(404);
    expect((await call(editor, ruleRoute.DELETE, "DELETE", params)).status).toBe(404);
    expect((await call(editor, rulesRoute.GET, "GET")).json).toEqual([]);
    expect(
      await db.select().from(comparisonRule).where(eq(comparisonRule.id, foreign.id)),
    ).toHaveLength(1);
  });

  it("el nombre no se repite en un espacio, y una regla no se pisa sin haberla visto", async () => {
    const { json } = await create(editor, "comercial", weeks);
    const again = await create(editor, "comercial", weeks);
    expect(again.status).toBe(409);
    expect(again.json.error.details.reason).toBe("name_taken");
    const params = { ruleId: json.id as string };
    await call(editor, ruleRoute.PATCH, "PATCH", params, { alignment: weeks, baseRevision: 1 });
    const stale = await call(editor, ruleRoute.PATCH, "PATCH", params, {
      alignment: weeks,
      baseRevision: 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.json.error.details).toMatchObject({ reason: "stale_rule", revision: 2 });
  });

  it.each<[string, unknown]>([
    ["un nombre que ninguna página podría escribir", { name: "Con Espacios", alignment: weeks }],
    ["una alineación que no existe", { name: "rara", alignment: { kind: "nearest" } }],
    ["desplazar cero", { name: "cero", alignment: { kind: "shift", amount: 0, unit: "day" } }],
    ["un campo de más", { name: "demas", alignment: weeks, timezone: "x" }],
  ])("rechaza %s", async (_what, body) => {
    const answer = await call(editor, rulesRoute.POST, "POST", {}, body);
    expect(answer.status).toBe(400);
    expect((await call(editor, rulesRoute.GET, "GET")).json).toEqual([]);
  });

  it("un calendario de otro espacio no sirve, y no se distingue de uno que no existe", async () => {
    const otherSpace = await insertWorkspace(db, `otro-${uuidv7().slice(-10)}`, "XTS");
    const stranger = await person(otherSpace, OWNER_ROLE);
    const foreign = await publishedDataset(otherSpace, stranger, calendarColumns());
    for (const dataset of [foreign, uuidv7()]) {
      const answer = await create(editor, "ajena", calendar(dataset));
      expect(answer.status).toBe(400);
      expect(answer.json.error.details).toEqual({
        reason: "invalid_calendar",
        problems: [{ reason: "calendar_not_found", params: {} }],
      });
    }
  });

  it("un calendario al que le faltan sus columnas de fecha no sirve", async () => {
    const answer = await create(editor, "rota", {
      ...calendar(),
      dateColumn: "no_esta",
      compareColumn: "nota",
    });
    expect(answer.json.error.details.problems).toEqual([
      { reason: "calendar_column", params: { column: "no_esta", problem: "unknown" } },
      { reason: "calendar_column", params: { column: "nota", problem: "wrong_type" } },
    ]);
  });
});

describe("las páginas que nombran una regla", () => {
  it("sin la regla no se publica; con ella, sí", async () => {
    const made = await newPage("comercial");
    expect(made.check).toMatchObject({ publishable: false });
    expect(made.check.problems).toEqual([
      {
        path: "/widgets/0/data/compare/against/name",
        reason: "unknown_comparison_rule",
        params: { name: "comercial" },
      },
    ]);
    await createComparisonRule(deps(), editor, {
      workspaceId,
      name: "comercial",
      alignment: calendar(),
    });
    const published = await publishPageVersion(pageDeps(), editor, {
      workspaceId,
      pageId: made.page.id,
      versionId: made.version.id,
    });
    expect(published.published).toBe(true);
  });

  it("el calendario cuenta como dataset en uso: borrarlo pide confirmar y deja el error", async () => {
    await createComparisonRule(deps(), editor, {
      workspaceId,
      name: "comercial",
      alignment: calendar(),
    });
    const made = await newPage("comercial", "Tablero comercial");
    const usages = await getDatasetUsages(datasetDeps(), owner, {
      workspaceId,
      datasetId: calendarId,
    });
    expect(usages.map((u) => [u.kind, u.name])).toEqual([
      ["page", "Tablero comercial"],
      ["comparison_rule", "comercial"],
    ]);

    await expect(
      deleteDataset(datasetDeps(), owner, { workspaceId, datasetId: calendarId }),
    ).rejects.toMatchObject({ code: "conflict" });
    await deleteDataset(datasetDeps(), owner, {
      workspaceId,
      datasetId: calendarId,
      confirm: true,
    });

    // The rule stays, and publishing the page says where it is broken and why.
    await expect(
      publishPageVersion(pageDeps(), editor, {
        workspaceId,
        pageId: made.page.id,
        versionId: made.version.id,
      }),
    ).rejects.toMatchObject({
      details: {
        reason: "page_not_publishable",
        problems: [
          {
            path: "/widgets/0/data/compare/against/name",
            reason: "broken_comparison_calendar",
            params: { name: "comercial", calendar: "calendar_not_found" },
          },
        ],
      },
    });
  });

  it("borrar una regla que una página nombra pide confirmar", async () => {
    const { json } = await create(editor, "comercial", weeks);
    const made = await newPage("comercial", "Tablero comercial");
    const params = { ruleId: json.id as string };
    const refused = await call(editor, ruleRoute.DELETE, "DELETE", params);
    expect(refused.status).toBe(409);
    expect(refused.json.error.details).toEqual({
      reason: "comparison_rule_in_use",
      usages: [{ id: made.page.id, name: "Tablero comercial" }],
    });
    expect((await call(editor, ruleRoute.DELETE, "DELETE", params, { confirm: true })).status).toBe(
      204,
    );
  });

  it("una página borrada no retiene la regla que nombraba", async () => {
    const { json } = await create(editor, "comercial", weeks);
    const made = await newPage("comercial", "Tablero comercial");
    await deletePage({ db }, editor, { workspaceId, pageId: made.page.id });
    const params = { ruleId: json.id as string };
    expect((await call(editor, ruleRoute.DELETE, "DELETE", params)).status).toBe(204);
  });

  /**
   * Where a page can name a rule is written twice: in `pageComparisonRuleNames` and in the query of
   * `versionNamesRule`. This test compares the two.
   */
  it("la consulta mira los mismos lugares que `pageComparisonRuleNames`", async () => {
    const against = (name: string) => ({ compare: { against: { kind: "rule", name } } });
    const stored = {
      schemaVersion: 1,
      title: "Todos los lugares",
      datasets: { ventas: { id: salesId } },
      variables: {
        alternador: { type: "comparison", default: { kind: "rule", name: "en_variable" } },
        sin_valor: { type: "comparison", default: null },
        // A text saying «rule» names no rule.
        texto: { type: "text", default: "rule" },
      },
      widgets: [
        { data: { ...against("en_widget"), extra: { total: against("en_adicional") } } },
        { data: against("en_segundo") },
        { modelData: against("en_modelo") },
        { modelData: { setsPeriod: { against: { kind: "rule", name: "en_conjunto" } } } },
        // A widget's options name no rules, even if they look like it.
        { options: { compare: { against: { kind: "rule", name: "en_opciones" } } } },
        { data: { compare: { against: { kind: "variable", name: "alternador" } } } },
      ],
    };
    const [row] = await db
      .insert(page)
      .values({ workspaceId, name: "Lugares", slug: `lugares-${uuidv7()}` })
      .returning();
    if (!row) throw new Error("no page");
    const [version] = await db
      .insert(pageVersion)
      .values({
        workspaceId,
        pageId: row.id,
        number: 1,
        schemaVersion: 1,
        document: stored,
        datasetIds: [salesId],
      })
      .returning();
    if (!version) throw new Error("no version");
    const matches = async (name: string) =>
      (
        await db
          .select({ id: pageVersion.id })
          .from(pageVersion)
          .where(and(eq(pageVersion.id, version.id), versionNamesRule([name])))
      ).length === 1;

    const expected = pageComparisonRuleNames(stored as unknown as Page);
    expect(expected).toEqual([
      "en_adicional",
      "en_conjunto",
      "en_modelo",
      "en_segundo",
      "en_variable",
      "en_widget",
    ]);
    const found: string[] = [];
    for (const name of [...expected, "en_opciones", "alternador", "rule"]) {
      if (await matches(name)) found.push(name);
    }
    expect(found).toEqual(expected);
  });
});

// ── Two changes at once ────────────────────────────────────────────────────────────────

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * The barrier: another transaction takes `take` and does not commit. The operations are launched,
 * it is waited until the database says all wait for a lock, and only then it is released.
 */
async function atOnce<T>(
  take: (tx: Tx) => Promise<unknown>,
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
  const running: Promise<PromiseSettledResult<T>>[] = [];
  try {
    // One at a time, in this order: each is left in line behind the previous one.
    for (const operation of operations) {
      running.push(
        Promise.allSettled([operation()]).then(([result]) => result as PromiseSettledResult<T>),
      );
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
        .toBe(running.length);
    }
  } finally {
    release();
    await holder;
  }
  return Promise.all(running);
}

const reasonOf = (result: PromiseSettledResult<unknown> | undefined) =>
  result?.status === "rejected"
    ? (result.reason as { details?: { reason?: string } }).details?.reason
    : "ok";

describe("dos cambios a la vez", () => {
  it("el tope no se pasa aunque dos creen la última a la vez", async () => {
    await db.insert(comparisonRule).values(
      Array.from({ length: COMPARISON_RULES_MAX - 1 }, (_, index) => ({
        workspaceId,
        name: `regla_${index}`,
        schemaVersion: 1,
        document: { schemaVersion: 1, alignment: weeks },
      })),
    );
    const one = (name: string) => () =>
      createComparisonRule(deps(), editor, { workspaceId, name, alignment: weeks });
    const results = await atOnce(
      (tx) => tx.execute(sql`select 1 from workspace where id = ${workspaceId} for update`),
      [one("ultima_a"), one("ultima_b")],
    );
    expect(results.map(reasonOf).sort()).toEqual(["ok", "too_many_comparison_rules"]);
    const total = await db
      .select({ id: comparisonRule.id })
      .from(comparisonRule)
      .where(eq(comparisonRule.workspaceId, workspaceId));
    expect(total).toHaveLength(COMPARISON_RULES_MAX);
  });

  it("dos cambios de la misma regla: entra uno y el otro se entera", async () => {
    const rule = await createComparisonRule(deps(), editor, {
      workspaceId,
      name: "comercial",
      alignment: weeks,
    });
    const change = (amount: number) => () =>
      updateComparisonRule(deps(), editor, {
        workspaceId,
        ruleId: rule.id,
        alignment: { kind: "shift", amount, unit: "day" },
        baseRevision: 1,
      });
    const results = await atOnce(
      (tx) => tx.select().from(comparisonRule).where(eq(comparisonRule.id, rule.id)).for("update"),
      [change(1), change(2)],
    );
    expect(results.map(reasonOf)).toEqual(["ok", "stale_rule"]);
  });

  it("publicar y borrar la regla a la vez: quien borra ve la página publicada", async () => {
    const rule = await createComparisonRule(deps(), editor, {
      workspaceId,
      name: "comercial",
      alignment: weeks,
    });
    const made = await newPage("comercial");
    // The barrier holds the dataset: publishing already has the rule and waits there.
    const results = await atOnce<unknown>(
      (tx) => tx.execute(sql`select 1 from dataset where id = ${salesId} for update`),
      [
        () =>
          publishPageVersion(pageDeps(), editor, {
            workspaceId,
            pageId: made.page.id,
            versionId: made.version.id,
          }),
        () => deleteComparisonRule(deps(), editor, { workspaceId, ruleId: rule.id }),
      ],
    );
    expect(results.map(reasonOf)).toEqual(["ok", "comparison_rule_in_use"]);
  });

  it("guardar una regla y borrar su calendario a la vez: quien borra ve la regla", async () => {
    const results = await atOnce<unknown>(
      (tx) => tx.execute(sql`select 1 from dataset where id = ${calendarId} for update`),
      [
        () =>
          createComparisonRule(deps(), editor, {
            workspaceId,
            name: "comercial",
            alignment: calendar(),
          }),
        () => deleteDataset(datasetDeps(), owner, { workspaceId, datasetId: calendarId }),
      ],
    );
    expect(results.map(reasonOf)).toEqual(["ok", "in_use"]);
  });
});
