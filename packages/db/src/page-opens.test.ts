/** The openings of the pages (ADR 0401) against a real database. */
import { uuidv7 } from "@mixto/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { findActor, noteMemberSeen } from "./actor";
import type { Database } from "./client";
import { notePageOpen, prunePageOpens } from "./page-opens";
import { member, page, pageOpen, pageVersion, user, workspace } from "./schema";
import { createTestDatabase, type TestDatabase } from "./test-database";

const DAY = 86_400_000;
let t: TestDatabase;
let db: Database;
let workspaceId: string;
let ana: string;
let leo: string;

async function newSpace(slug: string) {
  const id = uuidv7();
  await db.insert(workspace).values({
    id,
    slug,
    name: slug,
    timezone: "Etc/UTC",
    locale: "en",
    currency: "XTS",
    weekStart: 1,
  });
  return id;
}

async function newPerson(name: string) {
  const id = uuidv7();
  await db.insert(user).values({ id, name, email: `${name}@example.test` });
  await db.insert(member).values({ workspaceId, userId: id, role: "viewer" });
  return id;
}

async function newPage(published = true) {
  const id = uuidv7();
  const versionId = uuidv7();
  await db.insert(page).values({ id, workspaceId, name: id, slug: `p-${id}` });
  await db.insert(pageVersion).values({
    id: versionId,
    workspaceId,
    pageId: id,
    number: 1,
    schemaVersion: 1,
    document: { schemaVersion: 1 },
    datasetIds: [],
  });
  if (published) {
    await db.update(page).set({ publishedVersionId: versionId }).where(eq(page.id, id));
  }
  return id;
}

const opensOf = (pageId: string) =>
  db.select().from(pageOpen).where(eq(pageOpen.pageId, pageId)).orderBy(pageOpen.openedAt);

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  workspaceId = await newSpace("opens");
  ana = await newPerson("ana");
  leo = await newPerson("leo");
});
beforeEach(() => db.delete(pageOpen));
afterAll(() => t?.drop());

describe("noting an opening", () => {
  it("keeps who, when and how long its data took", async () => {
    const pageId = await newPage();
    await notePageOpen(db, { workspaceId, pageId, userId: ana, readyMs: 840 });
    await notePageOpen(db, { workspaceId, pageId, userId: leo, readyMs: null });
    const rows = await opensOf(pageId);
    expect(rows.map(({ userId, readyMs }) => [userId, readyMs]).sort()).toEqual(
      [
        [ana, 840],
        [leo, null],
      ].sort(),
    );
    expect(Math.abs(Date.now() - (rows[0]?.openedAt.getTime() ?? 0))).toBeLessThan(60_000);
  });

  it("counts reloading once, and coming back later again", async () => {
    const pageId = await newPage();
    const open = { workspaceId, pageId, userId: ana, readyMs: 10 };
    expect(await notePageOpen(db, open)).toBe(true);
    expect(await notePageOpen(db, open)).toBe(true);
    expect(await opensOf(pageId)).toHaveLength(1);
    await db.update(pageOpen).set({ openedAt: new Date(Date.now() - 61_000) });
    await notePageOpen(db, open);
    expect(await opensOf(pageId)).toHaveLength(2);
  });

  it("leaves nothing for a page that cannot be opened, and says so", async () => {
    const draft = await newPage(false);
    const deleted = await newPage();
    await db.update(page).set({ deletedAt: new Date() }).where(eq(page.id, deleted));
    const ours = await newPage();
    const other = await newSpace("neighbor");
    for (const open of [
      { workspaceId, pageId: draft },
      { workspaceId, pageId: deleted },
      { workspaceId: other, pageId: ours },
      { workspaceId, pageId: uuidv7() },
    ]) {
      expect(await notePageOpen(db, { ...open, userId: ana, readyMs: 1 })).toBe(false);
    }
    expect(await db.select().from(pageOpen)).toEqual([]);
  });
});

describe("forgetting the old ones", () => {
  it("keeps the last opening of each page, without its person", async () => {
    const now = new Date("2027-06-01T12:00:00Z");
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    const used = await newPage();
    const left = await newPage();
    const row = (pageId: string, days: number, userId = ana) => ({
      workspaceId,
      pageId,
      userId,
      openedAt: ago(days),
    });
    await db
      .insert(pageOpen)
      .values([row(used, 200), row(used, 120), row(used, 5), row(left, 300), row(left, 150, leo)]);

    expect(await prunePageOpens(db, ago(90))).toBe(3);
    const days = (rows: { openedAt: Date; userId: string | null }[]) =>
      rows.map(({ openedAt, userId }) => [(now.getTime() - openedAt.getTime()) / DAY, userId]);
    expect(days(await opensOf(used))).toEqual([[5, ana]]);
    expect(days(await opensOf(left))).toEqual([[150, null]]);
    // Again, there is nothing else to forget.
    expect(await prunePageOpens(db, ago(90))).toBe(0);
  });

  it("keeps one of two openings at the same instant", async () => {
    const pageId = await newPage();
    const openedAt = new Date("2026-01-01T00:00:00Z");
    await db.insert(pageOpen).values([
      { workspaceId, pageId, userId: ana, openedAt },
      { workspaceId, pageId, userId: leo, openedAt },
    ]);
    expect(await prunePageOpens(db, new Date("2027-01-01T00:00:00Z"))).toBe(1);
    expect(await opensOf(pageId)).toHaveLength(1);
  });

  it("an opening stays when its person goes away", async () => {
    const pageId = await newPage();
    const gone = await newPerson("gone");
    await notePageOpen(db, { workspaceId, pageId, userId: gone, readyMs: 5 });
    await db.delete(user).where(eq(user.id, gone));
    expect((await opensOf(pageId)).map(({ userId }) => userId)).toEqual([null]);
  });
});

describe("the last entry of a member", () => {
  const seen = async () =>
    (await db.select().from(member).where(eq(member.userId, leo))).map((row) => ({
      at: row.lastSeenAt,
      updated: row.updatedAt.getTime(),
    }))[0];

  it("is noted on coming in and once an hour, without changing the membership", async () => {
    const ref = { workspaceId, userId: leo };
    const before = await seen();
    expect(before?.at).toBeNull();
    await noteMemberSeen(db, ref);
    const first = await seen();
    expect(first?.at).toBeInstanceOf(Date);
    expect(first?.updated).toBe(before?.updated);

    const recent = new Date(Date.now() - 30 * 60_000);
    await db.update(member).set({ lastSeenAt: recent }).where(eq(member.userId, leo));
    await noteMemberSeen(db, ref);
    expect((await seen())?.at).toEqual(recent);

    const old = new Date(Date.now() - 2 * 60 * 60_000);
    await db.update(member).set({ lastSeenAt: old }).where(eq(member.userId, leo));
    await noteMemberSeen(db, ref);
    expect((await seen())?.at?.getTime()).toBeGreaterThan(old.getTime());
  });

  it("is not noted by what is done in their name", async () => {
    await db.update(member).set({ lastSeenAt: null }).where(eq(member.userId, leo));
    await findActor(db, { workspaceId, userId: leo });
    expect((await seen())?.at).toBeNull();
  });
});
