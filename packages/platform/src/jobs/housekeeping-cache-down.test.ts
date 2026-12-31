/**
 * The hourly cleanup with a cache that does not answer (ADR 0346): the run history is pruned all the
 * same, and the run still fails.
 */
import { uuidv7 } from "@mixto/core";
import { queryRun, workspace } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMemoryCache } from "../cache/memory";
import type { Cache } from "../cache/types";
import { housekeeping, RETENTION } from "./builtin";

let t: TestDatabase;

beforeAll(async () => {
  t = await createTestDatabase();
});
afterAll(async () => {
  await t.drop();
});

describe("limpieza con la caché caída", () => {
  it("poda el historial de ejecuciones y después da el fallo de la caché", async () => {
    const now = new Date("2030-03-10T15:00:00.000Z");
    const workspaceId = uuidv7();
    await t.db.insert(workspace).values({
      id: workspaceId,
      slug: "historial",
      name: "Historial",
      timezone: "Etc/UTC",
      locale: "es",
      currency: "XTS",
      weekStart: 1,
    });
    await t.db.insert(queryRun).values({
      id: uuidv7(),
      workspaceId,
      origin: "editor",
      status: "succeeded",
      durationMs: 5,
      createdAt: new Date(now.getTime() - RETENTION.queryRunsMs - 24 * 3600_000),
    });
    const down: Cache = {
      ...createMemoryCache(),
      prune: () => Promise.reject(new Error("the cache is down")),
    };

    await expect(housekeeping(t.db, down, now)).rejects.toThrow("the cache is down");
    expect(await t.db.select().from(queryRun)).toHaveLength(0);
  });
});
