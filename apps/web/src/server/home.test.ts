/**
 * What the home page knows of the workspace: whether there is already a connection, a dataset or a
 * page, and who is told. The names and people are made up.
 */

import { type Actor, OWNER_ROLE, uuidv7 } from "@mixto/core";
import {
  connection,
  type Database,
  dataset,
  datasetCopy,
  datasetSaved,
  page,
  pageVersion,
  queryRun,
  recordAudit,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  getHomeActivity,
  getHomeCounts,
  getHomeDatasets,
  getHomePageDetails,
  getHomeProgress,
} from "./home";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";

let t: TestDatabase;
let db: Database;
let workspaceId: string;
let otherWorkspaceId: string;
let admin: Actor;
let editor: Actor;
let viewer: Actor;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

beforeEach(async () => {
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  otherWorkspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const [a, e, v] = await Promise.all(
    ["ada", "eli", "vera"].map((n) => insertUser(db, `${n}-${uuidv7()}@ejemplo.test`, n)),
  );
  if (!a || !e || !v) throw new Error("no users");
  admin = await addMember(db, workspaceId, a.id, OWNER_ROLE);
  editor = await addMember(db, workspaceId, e.id, "editor");
  viewer = await addMember(db, workspaceId, v.id, "viewer");
});

async function newConnection(id: string, deleting = false): Promise<string> {
  const [c] = await db
    .insert(connection)
    .values({
      workspaceId: id,
      name: `Fuente ${uuidv7()}`,
      connectorId: "memory-sql",
      settingsVersion: 1,
      config: {},
      ...(deleting ? { deletingAt: new Date() } : {}),
    })
    .returning();
  if (!c) throw new Error("no connection");
  return c.id;
}

async function newDataset(id: string, connectionId: string, name?: string): Promise<string> {
  const [row] = await db
    .insert(dataset)
    .values({ workspaceId: id, connectionId, name: name ?? `Ventas ${uuidv7()}` })
    .returning();
  if (!row) throw new Error("no dataset");
  return row.id;
}

async function newPage(id: string, name?: string): Promise<string> {
  const slug = `p-${uuidv7().slice(-12)}`;
  const [row] = await db
    .insert(page)
    .values({ workspaceId: id, name: name ?? `Página ${slug}`, slug })
    .returning();
  if (!row) throw new Error("no page");
  return row.id;
}

describe("las cifras de la portada", () => {
  it("cuentan solo lo del espacio, sin lo que se está quitando, y solo a quien puede verlo", async () => {
    const c = await newConnection(workspaceId);
    await newConnection(workspaceId, true);
    await newConnection(otherWorkspaceId);
    await newDataset(workspaceId, c);
    await newDataset(workspaceId, c);
    expect(await getHomeCounts(db, admin, workspaceId)).toEqual({ connections: 1, datasets: 2 });
    expect(await getHomeCounts(db, viewer, workspaceId)).toEqual({
      connections: null,
      datasets: null,
    });
  });
});

describe("el avance de la portada", () => {
  it("un espacio vacío no tiene nada hecho", async () => {
    expect(await getHomeProgress(db, admin, workspaceId)).toEqual({
      hasConnections: false,
      hasDatasets: false,
      hasPages: false,
    });
  });

  it("con una conexión y un dataset, los dos pasos están hechos", async () => {
    const c = await newConnection(workspaceId);
    expect(await getHomeProgress(db, admin, workspaceId)).toEqual({
      hasConnections: true,
      hasDatasets: false,
      hasPages: false,
    });
    await newDataset(workspaceId, c);
    expect(await getHomeProgress(db, admin, workspaceId)).toEqual({
      hasConnections: true,
      hasDatasets: true,
      hasPages: false,
    });
  });

  it("con una página, el tercer paso está hecho; la de otro espacio no cuenta", async () => {
    await newPage(otherWorkspaceId);
    expect((await getHomeProgress(db, admin, workspaceId)).hasPages).toBe(false);
    await newPage(workspaceId);
    expect((await getHomeProgress(db, editor, workspaceId)).hasPages).toBe(true);
    expect((await getHomeProgress(db, viewer, workspaceId)).hasPages).toBeNull();
    await db.update(page).set({ deletedAt: new Date() }).where(eq(page.workspaceId, workspaceId));
    expect((await getHomeProgress(db, editor, workspaceId)).hasPages).toBe(false);
  });

  it("lo de otro espacio y una conexión que se está quitando no cuentan", async () => {
    const elsewhere = await newConnection(otherWorkspaceId);
    await newDataset(otherWorkspaceId, elsewhere);
    await newConnection(workspaceId, true);
    expect(await getHomeProgress(db, admin, workspaceId)).toEqual({
      hasConnections: false,
      hasDatasets: false,
      hasPages: false,
    });
  });

  it("quien no tiene el permiso de un paso no sabe si está hecho", async () => {
    const c = await newConnection(workspaceId);
    await newDataset(workspaceId, c);
    // Whoever edits queries sees the datasets, not the connections.
    expect(await getHomeProgress(db, editor, workspaceId)).toEqual({
      hasConnections: null,
      hasDatasets: true,
      hasPages: false,
    });
    expect(await getHomeProgress(db, viewer, workspaceId)).toEqual({
      hasConnections: null,
      hasDatasets: null,
      hasPages: null,
    });
  });

  it("no cuenta lo de un espacio donde la persona no tiene el permiso", async () => {
    await newConnection(otherWorkspaceId);
    expect(await getHomeProgress(db, admin, otherWorkspaceId)).toEqual({
      hasConnections: null,
      hasDatasets: null,
      hasPages: null,
    });
  });
});

const MINUTE = 60_000;
const NOW = new Date("2026-05-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE);

describe("the last version of each page of the home", () => {
  const version = (pageId: string, number: number, authorId: string | null, at: Date) =>
    db.insert(pageVersion).values({
      workspaceId,
      pageId,
      number,
      schemaVersion: 1,
      document: { schemaVersion: 1 },
      datasetIds: [],
      authorId,
      createdAt: at,
    });

  it("its last version, with who saved it and when", async () => {
    const id = await newPage(workspaceId);
    await version(id, 1, admin.userId, ago(30));
    await version(id, 2, editor.userId, ago(20));
    const orphan = await newPage(workspaceId);
    await version(orphan, 1, null, ago(5));
    const details = await getHomePageDetails(db, editor, workspaceId, [id, orphan]);
    expect(details.get(id)).toMatchObject({ number: 2, person: "eli", savedAt: ago(20) });
    expect(details.get(orphan)).toMatchObject({ number: 1, person: null });
  });

  it("nothing for whoever only reads, nor of a deleted page or of another workspace", async () => {
    const id = await newPage(workspaceId);
    await version(id, 1, admin.userId, ago(1));
    const elsewhere = await newPage(otherWorkspaceId);
    expect((await getHomePageDetails(db, viewer, workspaceId, [id])).size).toBe(0);
    expect([...(await getHomePageDetails(db, admin, workspaceId, [id, elsewhere])).keys()]).toEqual(
      [id],
    );
    await db.update(page).set({ deletedAt: new Date() }).where(eq(page.id, id));
    expect((await getHomePageDetails(db, admin, workspaceId, [id])).size).toBe(0);
  });
});

describe("how the data of the home are", () => {
  let source: string;
  beforeEach(async () => {
    source = await newConnection(workspaceId);
  });
  const run = (datasetId: string, at: Date, rest: Partial<typeof queryRun.$inferInsert> = {}) =>
    db.insert(queryRun).values({
      workspaceId,
      origin: "page",
      datasetId,
      datasetVersion: 1,
      status: "succeeded",
      durationMs: 5,
      createdAt: at,
      ...rest,
    });
  const broken = { status: "failed", errorCode: "source_error", errorClass: "timeout" } as const;
  const states = async () =>
    (await getHomeDatasets(db, editor, workspaceId, NOW)).map(({ name, state, readAt }) => [
      name,
      state,
      readAt?.toISOString() ?? null,
    ]);

  it("a live one is as of its last read from the source, not from the cache", async () => {
    const id = await newDataset(workspaceId, source, "Pedidos");
    await run(id, ago(60));
    await run(id, ago(5), { fromCache: true });
    expect(await states()).toEqual([["Pedidos", "ok", ago(60).toISOString()]]);
  });

  it("the one whose last read failed goes first; if it was read later, it is well again", async () => {
    const well = await newDataset(workspaceId, source, "Bien");
    const bad = await newDataset(workspaceId, source, "Mal");
    await run(well, ago(30), broken);
    await run(well, ago(3));
    await run(bad, ago(90));
    await run(bad, ago(50), broken);
    expect(await states()).toEqual([
      ["Mal", "failed", ago(90).toISOString()],
      ["Bien", "ok", ago(3).toISOString()],
    ]);
  });

  it("neither a draft that fails nor a value that does not fit count as stopped data", async () => {
    const id = await newDataset(workspaceId, source, "Nuevo");
    await run(id, ago(2), { ...broken, datasetVersion: null });
    await run(id, ago(1), { status: "failed", errorCode: "validation_failed" });
    expect(await states()).toEqual([["Nuevo", "ok", null]]);
  });

  it("a saved one is as of its copy: late past what is expected of it, failed if it did not refresh", async () => {
    const save = async (name: string, minutes: number, rest: object) => {
      const id = await newDataset(workspaceId, source, name);
      const [copy] = await db
        .insert(datasetCopy)
        .values({
          workspaceId,
          datasetId: id,
          datasetVersion: 1,
          fingerprint: "f",
          columns: { schemaVersion: 1 },
          positionColumn: "n",
          rowCount: 21504,
          bytes: 10,
          readAt: ago(minutes),
        })
        .returning();
      if (!copy) throw new Error("no copy");
      await db.insert(datasetSaved).values({
        datasetId: id,
        workspaceId,
        enabled: true,
        fallback: "source",
        copyId: copy.id,
        ...rest,
      });
    };
    await save("Al día", 10, { expectedSeconds: 3600 });
    await save("Atrasado", 61, { expectedSeconds: 3600 });
    await save("Sin plazo", 9000, {});
    await save("Caído", 20, { failedAt: ago(1), error: { code: "source_error" } });
    const list = await getHomeDatasets(db, editor, workspaceId, NOW);
    expect(list.map(({ name, state, saved }) => [name, state, saved])).toEqual([
      ["Caído", "failed", true],
      ["Atrasado", "late", true],
      ["Al día", "ok", true],
      ["Sin plazo", "ok", true],
    ]);
  });

  it("nothing for whoever does not query, nor of another workspace", async () => {
    await newDataset(workspaceId, source);
    await newDataset(otherWorkspaceId, await newConnection(otherWorkspaceId));
    expect(await getHomeDatasets(db, viewer, workspaceId, NOW)).toEqual([]);
    expect(await getHomeDatasets(db, editor, workspaceId, NOW)).toHaveLength(1);
  });
});

describe("what was done lately", () => {
  const did = (
    actor: Actor | null,
    action: Parameters<typeof recordAudit>[1]["action"],
    entityType: string,
    entityId: string,
    space = workspaceId,
  ) =>
    recordAudit(db, {
      workspaceId: space,
      actorId: actor?.userId ?? null,
      action,
      entityType,
      entityId,
    });
  const told = async (actor: Actor, limit = 10) =>
    (await getHomeActivity(db, actor, workspaceId, limit)).map(({ action, person, target }) => [
      person?.self ? "self" : (person?.name ?? null),
      action,
      target.name,
    ]);

  it("newest first, each kind with its own permission", async () => {
    const source = await newConnection(workspaceId);
    const pageId = await newPage(workspaceId, "Tiendas");
    const datasetId = await newDataset(workspaceId, source, "Pedidos");
    await did(admin, "connection.created", "connection", source);
    await did(admin, "dataset.created", "dataset", datasetId);
    await did(editor, "page.created", "page", pageId);
    const all = await told(admin);
    expect(all.map(([who, action]) => [who, action])).toEqual([
      ["eli", "page.created"],
      ["self", "dataset.created"],
      ["self", "connection.created"],
    ]);
    // Whoever edits does not see the connections; whoever only reads sees nothing.
    expect(await told(editor)).toEqual([
      ["self", "page.created", "Tiendas"],
      ["ada", "dataset.created", "Pedidos"],
    ]);
    expect(await told(viewer)).toEqual([]);
    expect(await told(admin, 1)).toHaveLength(1);
  });

  it("what one person does in a row to the same page is told once, with the last", async () => {
    const pageId = await newPage(workspaceId, "Tiendas");
    await did(admin, "page.created", "page", pageId);
    await did(admin, "page.version_saved", "page", pageId);
    await did(admin, "page.published", "page", pageId);
    await did(editor, "page.version_saved", "page", pageId);
    expect(await told(admin)).toEqual([
      ["eli", "page.version_saved", "Tiendas"],
      ["self", "page.published", "Tiendas"],
    ]);
  });

  it("neither what was deleted, nor what is of another workspace, nor what is not of the home", async () => {
    const gone = await newPage(workspaceId);
    const elsewhere = await newPage(otherWorkspaceId);
    await did(admin, "page.created", "page", gone);
    await did(admin, "page.created", "page", elsewhere, otherWorkspaceId);
    // A row that names a page of another workspace does not bring its name.
    await did(admin, "page.created", "page", elsewhere);
    await did(admin, "member.role_changed", "member", editor.userId);
    await db.update(page).set({ deletedAt: new Date() }).where(eq(page.id, gone));
    expect(await told(admin)).toEqual([]);
  });

  it("without the account of who did it, it is still told", async () => {
    const pageId = await newPage(workspaceId, "Tiendas");
    await did(null, "page.published", "page", pageId);
    expect(await told(admin)).toEqual([[null, "page.published", "Tiendas"]]);
  });
});
