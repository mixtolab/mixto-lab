/** How much each page is used (ADR 0401), counted from real openings in a real database. */
import { type Actor, OWNER_ROLE, uuidv7 } from "@mixto/core";
import { type Database, page, pageOpen, pageVersion, recordAudit, workspace } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pageUsage } from "./page-usage";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";

const DAY = 86_400_000;
/** In Santiago it is the 15th at 01:00; in UTC, already 04:00. */
const NOW = new Date("2027-06-15T05:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

let t: TestDatabase;
let db: Database;
let space: { id: string; timezone: string };
let editor: Actor;
let viewer: Actor;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  const id = await insertWorkspace(db, "usage", "XTS");
  space = { id, timezone: "America/Santiago" };
  editor = await addMember(db, id, (await insertUser(db, "eva@example.test")).id, "editor");
  viewer = await addMember(db, id, (await insertUser(db, "leo@example.test")).id, "viewer");
});
beforeEach(async () => {
  await db.delete(page);
  await since(ago(400));
});
afterAll(() => t?.drop());

const since = (usageSince: Date) =>
  db.update(workspace).set({ usageSince }).where(eq(workspace.id, space.id));

async function newPage(name: string, { workspaceId = space.id, published = true } = {}) {
  const id = uuidv7();
  const versionId = uuidv7();
  const own = { workspaceId, pageId: id };
  const createdBy = workspaceId === space.id ? editor.userId : null;
  await db.insert(page).values({ id, workspaceId, name, slug: `p-${id}`, createdBy });
  await db.insert(pageVersion).values({
    ...own,
    id: versionId,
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

const opened = (pageId: string, ...when: [at: Date, who?: Actor, readyMs?: number | null][]) =>
  db.insert(pageOpen).values(
    when.map(([openedAt, who = viewer, readyMs = null]) => ({
      workspaceId: space.id,
      pageId,
      userId: who.userId,
      readyMs,
      openedAt,
    })),
  );

const usage = (actor = editor) => pageUsage(db, actor, space, NOW);

describe("the use of the pages", () => {
  it("counts a month, its people and the middle time, and the last opening of any age", async () => {
    const sales = await newPage("Sales");
    await opened(
      sales,
      [ago(0.01), viewer, 900],
      [ago(3), editor, 100],
      [ago(29), viewer, 300],
      [ago(45), viewer, 9_000],
    );
    const old = await newPage("Old");
    await opened(old, [ago(200)], [ago(150)]);
    const result = await usage();
    expect(result.pages).toEqual([
      expect.objectContaining({
        name: "Sales",
        maker: "eva",
        opens: 3,
        people: 2,
        readyMs: 300,
        daysAgo: 0,
        lastOpenedAt: ago(0.01).toISOString(),
      }),
      expect.objectContaining({ name: "Old", opens: 0, people: 0, readyMs: null, daysAgo: 150 }),
    ]);
    expect(result.previousOpens).toBe(1);
    expect(result.sinceDays).toBe(400);
  });

  it("the days are those of the calendar of the workspace", async () => {
    const id = await newPage("Night");
    // Two hours before, and it was already yesterday in Santiago; in UTC it is the same day.
    await opened(id, [new Date("2027-06-15T03:00:00Z")]);
    expect((await usage()).pages[0]?.daysAgo).toBe(1);
    const utc = await pageUsage(db, editor, { ...space, timezone: "Etc/UTC" }, NOW);
    expect(utc.pages[0]?.daysAgo).toBe(0);
  });

  it("a page of the last day of the month counts at least once", async () => {
    const id = await newPage("Edge");
    // The start of the day, thirty days back: more than thirty times 24 hours.
    await opened(id, [new Date("2027-05-16T04:30:00Z")]);
    expect((await usage()).pages[0]).toMatchObject({ daysAgo: 30, opens: 1 });
  });

  it("does not compare with days that were not counted", async () => {
    await newPage("Sales");
    await since(ago(40));
    expect((await usage()).previousOpens).toBeNull();
  });

  it("says when a page nobody opened was first published, if it is known to be new", async () => {
    // The log is stamped with the real clock.
    await since(new Date(Date.now() - DAY));
    const publish = (entityId: string, before: unknown) =>
      recordAudit(db, {
        workspaceId: space.id,
        actorId: editor.userId,
        action: "page.published",
        entityType: "page",
        entityId,
        before,
        after: {},
      });
    const fresh = await newPage("Fresh");
    await publish(fresh, null);
    const before = await newPage("From before");
    await publish(before, { number: 1 });
    const found = new Map((await usage()).pages.map((one) => [one.name, one.publishedAt]));
    expect(found.get("Fresh")).toMatch(/^\d{4}-/);
    expect(found.get("From before")).toBeNull();
  });

  it("leaves out drafts, deleted pages and those of another workspace", async () => {
    await newPage("Draft", { published: false });
    const deleted = await newPage("Deleted");
    await db.update(page).set({ deletedAt: NOW }).where(eq(page.id, deleted));
    await newPage("Theirs", { workspaceId: await insertWorkspace(db, "usage-other", "XTS") });
    await newPage("Ours");
    expect((await usage()).pages.map(({ name }) => name)).toEqual(["Ours"]);
  });

  it("is for whoever builds the pages", async () => {
    await expect(usage(viewer)).rejects.toMatchObject({ code: "forbidden" });
    const owner = { ...editor, role: OWNER_ROLE };
    await expect(pageUsage(db, { ...owner, workspaceId: uuidv7() }, space, NOW)).rejects.toThrow();
  });
});
