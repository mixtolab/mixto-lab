/**
 * Las herramientas de descubrir por la puerta (F2b tarea 5, ADR 0268): qué se le ofrece a cada rol,
 * qué recibe cada uno al llamarlas, que respondan lo mismo que la app y que los ejemplos que
 * entregan sean páginas válidas. Con la base de verdad, las llaves de verdad y los widgets
 * instalados.
 */

import { createLogger, validatePage } from "@mixto/core";
import { type Database, dataset, page, session } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { validatePageWidgets, type WidgetRegistry } from "@mixto/widgets";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import { createAgentKey } from "../auth/agent-grants";
import { createSecurityLog } from "../auth/security-log";
import { getDataset, getVersion, listDatasets, MAX_LIST_LIMIT } from "../datasets";
import { getPage, listPages, PAGE_LIST_LIMIT } from "../pages";
import { openSession } from "../test-helpers";
import { workspaceTheme } from "../theme";
import { buildWidgetRegistry } from "../widgets";
import { type AgentDoorDeps, handleAgentDoor } from "./door";
import { LIST_ITEMS } from "./reading";
import { buildToolRegistry } from "./registry";
import { agentServices, FAR_NAMES, MARKS, OWN_NAMES, type Space, seedSpace } from "./testing/world";

/** Lo que las pruebas leen de una respuesta; cada herramienta trae su parte. */
type ReplyData = {
  datasets: { id: string }[];
  pages: { id: string }[];
  columns: unknown;
  parameters: unknown;
  document: { title: string };
  version: unknown;
  tokens: unknown;
  types: unknown[];
  example: unknown;
};

const ORIGIN = "http://mixto.test";
const ROLES = ["owner", "admin", "editor", "viewer"] as const;

/** Lo que puede cada quien. Quien solo mira no edita consultas ni páginas. */
const EVERYONE = ["describe_workspace", "get_page", "get_theme", "list_pages"];
const EDITORS = [
  "get_dataset",
  "get_page_schema",
  "get_widget_type",
  "list_connections",
  "list_datasets",
  "list_widget_types",
];
const ALL = [...EVERYONE, ...EDITORS].sort();

let t: TestDatabase;
let db: Database;
let own: Space;
let far: Space;
let widgets: WidgetRegistry;
let deps: AgentDoorDeps;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  own = await seedSpace(db, OWN_NAMES, "XTS");
  far = await seedSpace(db, FAR_NAMES, "XXX");
  widgets = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
  const logger = createLogger({ level: "error", sink: () => {} });
  deps = {
    db,
    logger,
    registry: buildToolRegistry(),
    widgets,
    connectors: agentServices(db).connectors,
    securityLog: createSecurityLog({ logger, timers: false }),
    appOrigin: ORIGIN,
    addressOf: () => null,
    trackAddress: false,
    fingerprintSecret: "un secreto de prueba con largo suficiente",
  };
});

afterAll(async () => {
  await t?.drop();
});

async function agentOf(space: Space, role: string) {
  const actor = await space.person(role);
  const sessionToken = await openSession(db, actor.userId);
  const [row] = await db
    .update(session)
    .set({ identifiedAt: sql`now()` })
    .where(eq(session.token, sessionToken))
    .returning({ id: session.id });
  if (!row) throw new Error("the session was not opened");
  const { key } = await createAgentKey(db, actor, {
    workspaceId: space.ids.workspaceId,
    session: { sessionId: row.id, sessionToken },
    name: "Asistente del huerto",
    // El ámbito más chico: descubrir no lee datos ni escribe.
    scope: "structure",
  });
  const send = async (method: string, params: object = {}) => {
    const response = await handleAgentDoor(
      new Request(`${ORIGIN}/api/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
      deps,
    );
    const text = await response.text();
    // La respuesta puede venir como JSON o como un evento con el JSON adentro.
    const json = text.startsWith("{") ? text : (text.match(/^data: (.*)$/m)?.[1] ?? text);
    return JSON.parse(json).result;
  };
  return {
    actor,
    async offered(): Promise<string[]> {
      const { tools } = await send("tools/list");
      return (tools as { name: string }[]).map((tool) => tool.name).sort();
    },
    /** La respuesta de la herramienta y su texto tal como sale. */
    async call(name: string, args: object = {}) {
      const result = await send("tools/call", { name, arguments: args });
      const text = (result.content as { text: string }[])[0]?.text ?? "";
      const reply = JSON.parse(text) as {
        ok: boolean;
        data: ReplyData;
        cut: { shown: number; total: number | null } | null;
        error?: { code: string; reason: string };
      };
      return { ...reply, text };
    },
  };
}

/** Una entrada buena de cada herramienta sobre lo del espacio propio. */
const inputs = (space: Space): Record<string, object> => ({
  describe_workspace: {},
  get_theme: {},
  list_connections: {},
  list_datasets: {},
  get_dataset: { dataset: space.ids.datasetId },
  list_widget_types: {},
  get_widget_type: { type: widgets.list()[0]?.type },
  get_page_schema: {},
  list_pages: {},
  get_page: { page: space.ids.pageId },
});

describe("la matriz de permisos", () => {
  it("tiene una entrada para cada herramienta instalada", () => {
    expect(
      buildToolRegistry()
        .list()
        .map((tool) => tool.name),
    ).toEqual(ALL);
    expect(Object.keys(inputs(own)).sort()).toEqual(ALL);
  });

  it.each(ROLES)(
    "un %s recibe exactamente lo que su rol permite",
    async (role) => {
      const agent = await agentOf(own, role);
      const allowed = role === "viewer" ? EVERYONE : ALL;
      expect(await agent.offered()).toEqual([...allowed].sort());
      for (const [name, args] of Object.entries(inputs(own))) {
        const reply = await agent.call(name, args);
        if (allowed.includes(name)) {
          expect(reply.ok, `${role} ${name} ${reply.error?.reason}`).toBe(true);
        } else {
          expect(reply.error, `${role} ${name}`).toMatchObject({
            code: "forbidden",
            reason: "missing_permission",
          });
        }
        // Lo de la conexión, los valores de la consulta, el borrador ajeno y el otro espacio.
        for (const mark of [MARKS.host, MARKS.value, MARKS.otherDraft, MARKS.far]) {
          expect(reply.text, `${role} ${name}`).not.toContain(mark);
        }
      }
    },
    60_000,
  );

  it("quien es de otro espacio no alcanza nada de este", async () => {
    const outsider = await agentOf(far, "owner");
    for (const [name, args] of Object.entries(inputs(own))) {
      const reply = await outsider.call(name, args);
      // Llega a cada herramienta: lo ajeno no está, y lo demás le responde con lo de su espacio.
      if (name === "get_page" || name === "get_dataset") {
        expect(reply.error?.code, name).toBe("not_found");
      } else {
        expect(reply.ok, `${name} ${reply.error?.reason}`).toBe(true);
      }
      for (const mark of [MARKS.space, MARKS.connection, MARKS.dataset, MARKS.page]) {
        expect(reply.text, name).not.toContain(mark);
      }
    }
  }, 60_000);
});

describe("lo mismo que en la app", () => {
  it("datasets: los que la persona lista y las columnas de la versión publicada", async () => {
    const agent = await agentOf(own, "editor");
    const scope = { workspaceId: own.ids.workspaceId, datasetId: own.ids.datasetId };
    const listed = await listDatasets({ db }, agent.actor, scope.workspaceId);
    const reply = await agent.call("list_datasets");
    expect(reply.data.datasets.map((d: { id: string }) => d.id)).toEqual(listed.map((d) => d.id));

    const summary = await getDataset({ db }, agent.actor, scope);
    const version = await getVersion({ db }, agent.actor, {
      ...scope,
      versionId: summary.published?.id ?? "",
    });
    const read = await agent.call("get_dataset", { dataset: scope.datasetId });
    // La publicada, aunque haya una versión posterior.
    expect(read.data.columns).toEqual(version.definition.columns);
    expect(read.data.parameters).toEqual([
      {
        name: "cosecha",
        type: "choice",
        itemType: null,
        label: "Cosecha",
        needsValue: true,
        choices: [
          { value: "temprana", label: "Temprana" },
          { value: "tardia", label: null },
        ],
      },
      {
        name: "sector",
        type: "text",
        itemType: null,
        label: null,
        needsValue: false,
        choices: [],
      },
    ]);
  });

  it("la búsqueda no mira la consulta, aunque la de la app sí", async () => {
    const agent = await agentOf(own, "editor");
    // Palabras que están en el texto de la consulta y en ningún nombre.
    for (const search of ["parcela", MARKS.value]) {
      const inApp = await listDatasets({ db }, agent.actor, own.ids.workspaceId, { search });
      expect(inApp, search).not.toHaveLength(0);
      expect((await agent.call("list_datasets", { search })).data.datasets, search).toEqual([]);
    }
  });

  it("páginas: quien mira ve solo lo publicado, y quien edita la última guardada", async () => {
    const viewer = await agentOf(own, "viewer");
    const editor = await agentOf(own, "editor");
    const { workspaceId, pageId, draftPageId } = own.ids;
    for (const agent of [viewer, editor]) {
      const listed = await listPages({ db }, agent.actor, workspaceId);
      const reply = await agent.call("list_pages");
      expect(reply.data.pages.map((p: { id: string }) => p.id)).toEqual(listed.map((p) => p.id));
    }
    const published = await getPage({ db }, viewer.actor, { workspaceId, pageId });
    const seen = await viewer.call("get_page", { page: pageId });
    expect(seen.data.document).toEqual(published.document);
    expect(seen.data.version).toMatchObject({ number: 1, published: true });
    expect(
      (await viewer.call("get_page", { page: pageId, version: "latest" })).error,
    ).toMatchObject({ code: "forbidden" });
    expect((await viewer.call("get_page", { page: draftPageId })).error).toMatchObject({
      code: "not_found",
    });

    const latest = await editor.call("get_page", { page: pageId });
    expect(latest.data.version).toMatchObject({ number: 2, published: false });
    expect(latest.data.document.title).toBe(`${MARKS.page} en cambios`);
    const asked = await editor.call("get_page", { page: pageId, version: "published" });
    expect(asked.data.document).toEqual(published.document);
  });

  it("el tema y el espacio", async () => {
    const agent = await agentOf(own, "viewer");
    const theme = await workspaceTheme(db, own.ids.workspaceId);
    expect((await agent.call("get_theme")).data.tokens).toEqual(JSON.parse(JSON.stringify(theme)));
    expect((await agent.call("describe_workspace")).data).toEqual({
      name: MARKS.space,
      language: "es",
      formatLocale: null,
      timeZone: "Etc/UTC",
      currency: "XTS",
      weekStart: 1,
    });
  });
});

describe("los ejemplos que entregan son páginas válidas", () => {
  it("la página vacía del formato", async () => {
    const agent = await agentOf(own, "editor");
    const reply = await agent.call("get_page_schema");
    expect(validatePage(reply.data.example)).toMatchObject({ ok: true });
  });

  it("un ejemplo por cada widget instalado", async () => {
    const agent = await agentOf(own, "editor");
    const listed = await agent.call("list_widget_types");
    expect(listed.data.types).toHaveLength(widgets.list().length);
    const failed: string[] = [];
    for (const { type } of widgets.list()) {
      const reply = await agent.call("get_widget_type", { type });
      const example = reply.data?.example;
      const checked = example === undefined ? undefined : validatePageWidgets(example, widgets);
      if (!checked?.ok) {
        failed.push(
          `${type}: ${JSON.stringify(checked?.problems ?? reply.error ?? "sin ejemplo")}`,
        );
      }
    }
    expect(failed).toEqual([]);
  }, 60_000);
});

describe("listas más largas que las de la app", () => {
  it("la búsqueda llega a todo y el total es el de verdad", async () => {
    const big = await seedSpace(db, OWN_NAMES, "XTS");
    const { workspaceId, connectionId } = big.ids;
    const agent = await agentOf(big, "editor");
    const by = { workspaceId, createdBy: agent.actor.userId };
    // Más que lo que entrega la lista de la app, y «Zeta» con el número más alto queda al final.
    const pages = PAGE_LIST_LIMIT + 20;
    const datasets = MAX_LIST_LIMIT + 5;
    const zeta = (n: number) => `Zeta ${String(n).padStart(4, "0")}`;
    await db
      .insert(page)
      .values(Array.from({ length: pages }, (_, n) => ({ ...by, name: zeta(n), slug: `z-${n}` })));
    await db
      .insert(dataset)
      .values(Array.from({ length: datasets }, (_, n) => ({ ...by, connectionId, name: zeta(n) })));

    for (const [tool, field, last, seeded] of [
      ["list_pages", "pages", pages - 1, 2],
      ["list_datasets", "datasets", datasets - 1, 2],
    ] as const) {
      const all = await agent.call(tool);
      expect(all.data[field], tool).toHaveLength(LIST_ITEMS);
      expect(all.cut, tool).toMatchObject({ shown: LIST_ITEMS, total: last + 1 + seeded });
      const one = await agent.call(tool, { search: zeta(last).toUpperCase() });
      expect(one.data[field], tool).toHaveLength(1);
      expect(one.cut, tool).toBeNull();
    }
  }, 60_000);
});
