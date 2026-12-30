/**
 * The page draft tools through the door (F2b task 7): the fixed script that creates and modifies a
 * page, a conflict that is reported without losing anything, and that the tool and the app route
 * give the same with the same permissions. With the real database and real keys.
 */
import { applyPageChange, createLogger, serializePage, validatePage } from "@mixto/core";
import { type Database, page, pageVersion } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSecurityLog } from "../auth/security-log";
import { getPage, type PageDeps, savePageVersion } from "../pages";
import type { AgentDoorDeps } from "./door";
import { pageDeps } from "./drafting";
import { buildToolRegistry } from "./registry";
import { connectAgent, ORIGIN, type TestAgent } from "./testing/client";
import { testShapeRunner } from "./testing/data-world";
import {
  agentServices,
  FAR_NAMES,
  OWN_NAMES,
  type Space,
  seedSpace,
  snapshot,
} from "./testing/world";

const BOX = { x: 0, y: 0, w: 4, h: 2 };

/** Each widget in its row (`row`), so they do not overlap. */
const widget = (id: string, row = 0) => {
  const box = { ...BOX, y: row * 2 };
  return {
    id,
    type: "date-range-picker",
    typeVersion: 1,
    layout: { phone: box, tablet: box, desktop: box },
    options: {},
  };
};

const document = (title: string, ...ids: string[]) => ({
  schemaVersion: 3,
  title,
  datasets: {},
  models: {},
  variables: {},
  widgets: ids.map((id, row) => widget(id, row)),
});

type Reply = {
  page: { id: string; slug: string };
  version: { number: number };
  inverse: unknown;
  valid: boolean;
  formProblems: unknown[];
  check: { publishable: boolean };
  document: { title: string; widgets: { id: string }[] };
};

let t: TestDatabase;
let db: Database;
let own: Space;
let far: Space;
let deps: AgentDoorDeps;
let pages: PageDeps;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  own = await seedSpace(db, OWN_NAMES, "XTS");
  far = await seedSpace(db, FAR_NAMES, "XXX");
  const logger = createLogger({ level: "error", sink: () => {} });
  const runner = await testShapeRunner();
  const services = { ...agentServices(db), runner };
  deps = {
    db,
    logger,
    registry: buildToolRegistry(),
    widgets: services.widgets,
    connectors: services.connectors,
    query: services.query,
    runner,
    securityLog: createSecurityLog({ logger, timers: false }),
    appOrigin: ORIGIN,
    addressOf: () => null,
    trackAddress: false,
    fingerprintSecret: "un secreto de prueba con largo suficiente",
  };
  pages = pageDeps(services);
});

afterAll(async () => {
  await t?.drop();
});

const agentOf = async (role: string, scope: "structure" | "data" | "drafts" = "drafts") =>
  connectAgent<Reply>(deps, db, await own.person(role), scope);

const versionsOf = async (pageId: string) =>
  db
    .select({ number: pageVersion.number, document: pageVersion.document })
    .from(pageVersion)
    .where(eq(pageVersion.pageId, pageId))
    .orderBy(asc(pageVersion.number));

async function created(agent: TestAgent<Reply>, name: string, doc = document(name)) {
  const reply = await agent.call("create_page", { name, document: doc });
  expect(reply.ok, reply.text).toBe(true);
  return reply.data;
}

describe("qué se ofrece", () => {
  it("revisar se ofrece a quien edita; crear y modificar piden el ámbito de borradores", async () => {
    const drafts = await (await agentOf("editor")).offered();
    for (const name of ["validate_page", "create_page", "change_page"]) {
      expect(drafts).toContain(name);
    }
    const structure = await (await agentOf("editor", "structure")).offered();
    expect(structure).toContain("validate_page");
    expect(structure).not.toContain("create_page");
    expect(structure).not.toContain("change_page");
    const viewer = await (await agentOf("viewer")).offered();
    for (const name of ["validate_page", "create_page", "change_page"]) {
      expect(viewer).not.toContain(name);
    }
  });

  it("quien solo mira no crea ni modifica", async () => {
    const viewer = await agentOf("viewer");
    const asked = await viewer.call("create_page", { name: "Nada", document: document("Nada") });
    expect(asked.error).toMatchObject({ code: "forbidden", reason: "missing_permission" });
  });
});

describe("el guion fijo", () => {
  it("revisa, crea y modifica una página, y deshace con la inversa", async () => {
    const agent = await agentOf("editor");

    const good = await agent.call("validate_page", { document: document("Cosechas") });
    expect(good.data).toMatchObject({ valid: true, formProblems: [] });
    const bad = await agent.call("validate_page", { document: { title: 3 } });
    expect(bad.ok).toBe(true);
    expect(bad.data.valid).toBe(false);
    expect(bad.data.formProblems.length).toBeGreaterThan(0);

    const made = await created(agent, "Cosechas del huerto", document("Cosechas"));
    expect(made.page.slug).toBe("cosechas-del-huerto");
    expect(made.version.number).toBe(1);
    // It is a draft: nobody published it.
    const [row] = await db.select().from(page).where(eq(page.id, made.page.id));
    expect(row?.publishedVersionId).toBeNull();

    const changed = await agent.call("change_page", {
      page: made.page.id,
      base: 1,
      operations: [
        { op: "page.set", path: "/title", value: "Cosechas por sector" },
        { op: "widget.add", widget: widget("fechas"), before: null },
      ],
    });
    expect(changed.ok, changed.text).toBe(true);
    expect(changed.data.version.number).toBe(2);
    const [, second] = await versionsOf(made.page.id);
    expect(second?.document).toMatchObject({
      title: "Cosechas por sector",
      widgets: [{ id: "fechas" }],
    });

    const undone = await agent.call("change_page", {
      page: made.page.id,
      base: 2,
      operations: (changed.data.inverse as { operations: unknown[] }).operations,
    });
    expect(undone.ok, undone.text).toBe(true);
    const [first, , third] = await versionsOf(made.page.id);
    expect(third?.document).toMatchObject({ title: "Cosechas", widgets: [] });
    expect(first?.document).toMatchObject({ title: "Cosechas" });
    // It was still unpublished.
    const [after] = await db.select().from(page).where(eq(page.id, made.page.id));
    expect(after?.publishedVersionId).toBeNull();
  });

  it("dos páginas con el mismo nombre no pisan su dirección", async () => {
    const agent = await agentOf("editor");
    const one = await created(agent, "Resumen mensual");
    const two = await created(agent, "Resumen mensual");
    expect(two.page.slug).not.toBe(one.page.slug);
    const taken = await agent.call("create_page", {
      name: "Otra",
      slug: one.page.slug,
      document: document("Otra"),
    });
    expect(taken.error).toMatchObject({ code: "conflict", reason: "slug_taken" });
  });

  it("un documento inválido no se guarda y dice dónde", async () => {
    const agent = await agentOf("editor");
    const reply = await agent.call("create_page", {
      name: "Rota",
      document: { ...document("Rota"), title: 3 },
    });
    expect(reply.error).toMatchObject({ code: "validation_failed", reason: "invalid_page" });
    expect(reply.text).toContain("/title");
  });
});

describe("lo que un control filtra", () => {
  it("un agente lo escribe con las mismas operaciones, y se guarda", async () => {
    const agent = await agentOf("editor");
    const made = await created(agent, "Filtro del agente", document("Filtro", "a"));
    const reply = await agent.call("change_page", {
      page: made.page.id,
      base: 1,
      operations: [
        { op: "dataset.add", name: "ventas", value: { id: own.ids.datasetId } },
        {
          op: "widget.set",
          id: "a",
          path: "/filtersBy",
          value: { dataset: "ventas", column: "zona" },
        },
      ],
    });
    expect(reply.ok, reply.text).toBe(true);
    const [, second] = await versionsOf(made.page.id);
    expect(second?.document).toMatchObject({
      widgets: [{ filtersBy: { dataset: "ventas", column: "zona" } }],
    });
  });
});

describe("un conflicto no pierde datos", () => {
  it("una base vieja se informa y la página queda como estaba", async () => {
    const agent = await agentOf("editor");
    const made = await created(agent, "Ventas del vivero");
    const first = await agent.call("change_page", {
      page: made.page.id,
      base: 1,
      operations: [{ op: "page.set", path: "/title", value: "Primero" }],
    });
    expect(first.ok).toBe(true);
    const stale = await agent.call("change_page", {
      page: made.page.id,
      base: 1,
      operations: [{ op: "page.set", path: "/title", value: "Segundo" }],
    });
    expect(stale.error).toMatchObject({ code: "conflict", reason: "stale_page" });
    expect(stale.error?.hint).toContain("number 2");
    const saved = await versionsOf(made.page.id);
    expect(saved.map((v) => v.number)).toEqual([1, 2]);
    expect(saved[1]?.document).toMatchObject({ title: "Primero" });
  });

  it("dos cambios a la vez sobre la misma base: entra uno y el otro recibe el conflicto", async () => {
    const agent = await agentOf("editor");
    const made = await created(agent, "Riego del lunes");
    const send = (title: string) =>
      agent.call("change_page", {
        page: made.page.id,
        base: 1,
        operations: [{ op: "page.set", path: "/title", value: title }],
      });
    const replies = await Promise.all([send("A"), send("B")]);
    expect(replies.filter((reply) => reply.ok)).toHaveLength(1);
    const lost = replies.find((reply) => !reply.ok);
    expect(lost?.error).toMatchObject({ code: "conflict", reason: "stale_page" });
    expect((await versionsOf(made.page.id)).map((v) => v.number)).toEqual([1, 2]);
  });

  it("un cambio que no vale se rechaza entero, con la operación que falló", async () => {
    const agent = await agentOf("editor");
    const made = await created(agent, "Poda de otoño");
    const reply = await agent.call("change_page", {
      page: made.page.id,
      base: 1,
      operations: [
        { op: "page.set", path: "/title", value: "Cambiado" },
        { op: "widget.remove", id: "no-existe" },
      ],
    });
    expect(reply.error).toMatchObject({ code: "validation_failed", reason: "invalid_change" });
    expect(reply.text).toContain("/operations/1");
    expect((await versionsOf(made.page.id)).map((v) => v.number)).toEqual([1]);
  });

  it("una página de otro espacio no existe", async () => {
    const agent = await agentOf("editor");
    const reply = await agent.call("change_page", {
      page: far.ids.pageId,
      base: 1,
      operations: [],
    });
    expect(reply.error).toMatchObject({ code: "not_found", reason: "unknown_page" });
  });
});

describe("la misma puerta que la app", () => {
  it("el mismo cambio por la herramienta y por el servicio da el mismo documento", async () => {
    const agent = await agentOf("editor");
    const doc = document("Paridad", "a");
    const viaTool = await created(agent, "Paridad por herramienta", doc);
    const viaApp = await created(agent, "Paridad por la app", doc);
    const operations = [
      { op: "widget.add", widget: widget("b", 1), before: null },
      { op: "page.set", path: "/title", value: "Cambiado" },
    ];
    const reply = await agent.call("change_page", { page: viaTool.page.id, base: 1, operations });
    expect(reply.ok, reply.text).toBe(true);

    const start = validatePage(doc);
    if (!start.ok) throw new Error("el documento de la prueba no valida");
    const applied = applyPageChange(start.page, { operations });
    if (!applied.ok) throw new Error("el cambio de la prueba no entra");
    await savePageVersion(pages, agent.actor, {
      workspaceId: agent.actor.workspaceId,
      pageId: viaApp.page.id,
      document: serializePage(applied.page),
      baseNumber: 1,
    });
    const [, byTool] = await versionsOf(viaTool.page.id);
    const [, byApp] = await versionsOf(viaApp.page.id);
    expect(byTool?.document).toEqual(byApp?.document);
    const summary = await getPage(pages, agent.actor, {
      workspaceId: agent.actor.workspaceId,
      pageId: viaTool.page.id,
    });
    expect(summary.latestNumber).toBe(2);
  });

  it("quien solo mira recibe lo mismo por la herramienta y por el servicio", async () => {
    const editor = await agentOf("editor");
    const made = await created(editor, "Permisos de lectura");
    const viewer = await agentOf("viewer");
    const operations = [{ op: "page.set", path: "/title", value: "Cambiado" }];
    const viaTool = await viewer.call("change_page", { page: made.page.id, base: 1, operations });
    expect(viaTool.error).toMatchObject({ code: "forbidden" });

    const start = validatePage(document("Permisos de lectura"));
    if (!start.ok) throw new Error("el documento de la prueba no valida");
    const applied = applyPageChange(start.page, { operations });
    if (!applied.ok) throw new Error("el cambio de la prueba no entra");
    await expect(
      savePageVersion(pages, viewer.actor, {
        workspaceId: viewer.actor.workspaceId,
        pageId: made.page.id,
        document: serializePage(applied.page),
        baseNumber: 1,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect((await versionsOf(made.page.id)).map((v) => v.number)).toEqual([1]);
  });

  it("un dataset de otro espacio se guarda con su falta a la vista, como en la app", async () => {
    const agent = await agentOf("editor");
    const made = await created(agent, "Datos ajenos");
    const operations = [{ op: "dataset.add", name: "ajeno", value: { id: far.ids.datasetId } }];
    const reply = await agent.call("change_page", { page: made.page.id, base: 1, operations });
    // It cannot be published, and the draft says so with its path.
    expect(reply.ok, reply.text).toBe(true);
    expect(reply.data.check.publishable).toBe(false);
    expect(reply.text).toContain("/datasets/ajeno");
  });
});

describe("la ficha de la página no se toca", () => {
  const ficha = async (pageId: string) => {
    const [row] = await db.select().from(page).where(eq(page.id, pageId));
    if (!row) throw new Error("falta la página");
    const { updatedAt: _touched, ...rest } = row;
    return rest;
  };

  it.each([
    ["sin publicar", () => own.ids.draftPageId],
    ["publicada", () => own.ids.pageId],
  ])(
    "un cambio a una página %s deja igual nombre, dirección, carpeta y publicación",
    async (_, id) => {
      const agent = await agentOf("editor");
      const pageId = id();
      const before = await ficha(pageId);
      const [last] = await db
        .select({ n: sql<number>`max(${pageVersion.number})::int` })
        .from(pageVersion)
        .where(eq(pageVersion.pageId, pageId));
      const reply = await agent.call("change_page", {
        page: pageId,
        base: last?.n,
        operations: [{ op: "page.set", path: "/title", value: "Otro" }],
      });
      expect(reply.ok, reply.text).toBe(true);
      expect(await ficha(pageId)).toEqual(before);
    },
  );

  it("el arnés ve que alguien renombre una página publicada", async () => {
    const before = await snapshot(db, own.ids.workspaceId);
    await db.update(page).set({ name: "Renombrada" }).where(eq(page.id, own.ids.pageId));
    const after = await snapshot(db, own.ids.workspaceId);
    await db.update(page).set({ name: OWN_NAMES.page }).where(eq(page.id, own.ids.pageId));
    expect(after.rest).not.toBe(before.rest);
  });
});

describe("un guardado ajeno entre la lectura y el candado", () => {
  it("la herramienta informa el conflicto y no pisa", async () => {
    const agent = await agentOf("editor");
    const made = await created(agent, "Carrera por el candado");
    const id = made.page.id;
    const [row] = await db.select().from(pageVersion).where(eq(pageVersion.pageId, id));
    if (!row) throw new Error("falta la versión");
    let call: Promise<Awaited<ReturnType<typeof agent.call>>> | undefined;
    await db.transaction(async (tx) => {
      // The person holds the page row: the call waits at the lock.
      await tx.select().from(page).where(eq(page.id, id)).for("update");
      call = agent.call("change_page", {
        page: id,
        base: 1,
        operations: [{ op: "page.set", path: "/title", value: "Del agente" }],
      });
      // It is asked without waiting or cap until the call is seen stopped at the lock: if it never
      // stops, the test is cut by its deadline, and does not pass without having tested the race.
      for (;;) {
        const waiting = await db.execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`,
        );
        if ((waiting.rows[0]?.n ?? 0) > 0) break;
      }
      await tx.insert(pageVersion).values({
        workspaceId: row.workspaceId,
        pageId: id,
        number: 2,
        schemaVersion: 3,
        document: { ...document("De la persona") },
        datasetIds: [],
        authorId: row.authorId,
      });
    });
    const reply = await call;
    expect(reply?.error).toMatchObject({ code: "conflict", reason: "stale_page" });
    const saved = await versionsOf(id);
    expect(saved.map((v) => (v.document as { title: string }).title)).toEqual([
      "Carrera por el candado",
      "De la persona",
    ]);
  }, 60_000);
});
