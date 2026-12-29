/**
 * Favorite pages (ADR 0299) against a real database: each person has their own, and a mark opens
 * nothing that was closed.
 */
import { type Actor, OWNER_ROLE } from "@mixto/core";
import type { Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import { favoritePageIds, setPageFavorite } from "./page-favorites";
import { createPage, type PageDeps, publishPageVersion } from "./pages";
import { ShapeRunner } from "./shape-runner";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";
import { buildWidgetRegistry } from "./widgets";

const COMPILED = await compiledWorker(SHAPE_WORKER);
const reviewer = new ShapeRunner({
  size: 1,
  memoryMb: 512,
  rowsMb: 256,
  workerOptions: COMPILED,
});

let t: TestDatabase;
let db: Database;
let pages: PageDeps;
let workspaceId: string;
let editor: Actor;
let viewer: Actor;
let outsider: Actor;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  pages = { db, widgets: buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false }), reviewer };
  workspaceId = await insertWorkspace(db, "favorites", "XTS");
  const other = await insertWorkspace(db, "neighbor", "XTS");
  const add = async (space: string, email: string, role: string) =>
    addMember(db, space, (await insertUser(db, email)).id, role);
  await add(workspaceId, "ana@example.test", OWNER_ROLE);
  editor = await add(workspaceId, "eva@example.test", "editor");
  viewer = await add(workspaceId, "leo@example.test", "viewer");
  outsider = await add(other, "otto@example.test", OWNER_ROLE);
});

afterAll(async () => {
  await reviewer.close();
  await t?.drop();
});

let slugs = 0;
async function newPage(publish: boolean) {
  const slug = `page-${++slugs}`;
  const made = await createPage(pages, editor, {
    workspaceId,
    name: slug,
    slug,
    document: { schemaVersion: 1, title: slug, datasets: {}, variables: {}, widgets: [] },
  });
  const target = { workspaceId, pageId: made.page.id };
  if (publish) await publishPageVersion(pages, editor, { ...target, versionId: made.version.id });
  return target;
}

const marked = async (actor: Actor) => [...(await favoritePageIds(db, actor, workspaceId))];

describe("favorite pages", () => {
  it("are each person's own, and marking twice is marking once", async () => {
    const target = await newPage(true);
    await setPageFavorite(pages, viewer, target, true);
    await setPageFavorite(pages, viewer, target, true);
    expect(await marked(viewer)).toEqual([target.pageId]);
    expect(await marked(editor)).toEqual([]);

    await setPageFavorite(pages, editor, target, false);
    expect(await marked(viewer)).toEqual([target.pageId]);
    await setPageFavorite(pages, viewer, target, false);
    expect(await marked(viewer)).toEqual([]);
  });

  it("cannot be a page one may not open", async () => {
    const draft = await newPage(false);
    const published = await newPage(true);
    for (const actor of [viewer, editor]) {
      await expect(setPageFavorite(pages, actor, draft, true)).rejects.toMatchObject({
        code: "not_found",
      });
    }
    await expect(setPageFavorite(pages, outsider, published, true)).rejects.toThrow();
    expect(await marked(viewer)).toEqual([]);
    expect(await marked(outsider)).toEqual([]);
  });
});
