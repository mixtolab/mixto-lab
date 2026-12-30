/**
 * What the home page knows of the workspace: whether there is already a connection, a dataset or a
 * page, and who is told. The names and people are made up.
 */

import { type Actor, OWNER_ROLE, uuidv7 } from "@mixto/core";
import { connection, type Database, dataset, page } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getHomeCounts, getHomeProgress } from "./home";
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

async function newDataset(id: string, connectionId: string): Promise<void> {
  await db.insert(dataset).values({ workspaceId: id, connectionId, name: `Ventas ${uuidv7()}` });
}

async function newPage(id: string): Promise<void> {
  const slug = `p-${uuidv7().slice(-12)}`;
  await db.insert(page).values({ workspaceId: id, name: `Página ${slug}`, slug });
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
