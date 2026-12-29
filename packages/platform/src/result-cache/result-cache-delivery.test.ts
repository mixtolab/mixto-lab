/**
 * What those waiting for a computation receive (ADR 0130), with two instances of the result cache
 * on the in-memory cache and on the Postgres one. With Redis it runs in
 * `result-cache-delivery-redis.test.ts`, which needs the service.
 */
import { readFile } from "node:fs/promises";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createMemoryCache } from "../cache/memory";
import { createPostgresCache } from "../cache/postgres";
import type { Cache, JsonValue } from "../cache/types";
import { createManualClock } from "../testing/clock";
import { describeResultCacheDelivery } from "../testing/result-cache-delivery";

let test: TestDatabase;

beforeAll(async () => {
  test = await createTestDatabase();
});
afterAll(async () => {
  await test.drop();
});
beforeEach(async () => {
  await test.db.execute(sql`truncate cache_entry`);
});

// The in-memory cache belongs to one process: both instances share it, which is the most possible
// in one process. What really separates the instances is tested by Postgres and Redis.
describeResultCacheDelivery("en memoria", async () => {
  const clock = createManualClock();
  const cache = createMemoryCache({ now: clock.now });
  return { cache, peer: cache, clock };
});

describeResultCacheDelivery("en Postgres", async () => {
  const clock = createManualClock();
  return {
    cache: createPostgresCache(test.db, { now: clock.now }),
    peer: createPostgresCache(test.db, { now: clock.now }),
    clock,
  };
});

/** The same adapter, with each operation `turns` event loop turns later. */
function lagging(cache: Cache, turns: number): Cache {
  const late = async <T>(work: () => Promise<T>): Promise<T> => {
    for (let turn = 0; turn < turns; turn += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return work();
  };
  return {
    get: <T extends JsonValue = JsonValue>(key: string) => late(() => cache.get<T>(key)),
    set: (key, value, options) => late(() => cache.set(key, value, options)),
    setIfAbsent: (key, value, options) => late(() => cache.setIfAbsent(key, value, options)),
    renewIfOwner: (key, owner, options) => late(() => cache.renewIfOwner(key, owner, options)),
    releaseIfOwner: (key, owner) => late(() => cache.releaseIfOwner(key, owner)),
    delete: (key) => late(() => cache.delete(key)),
    prune: () => late(() => cache.prune()),
  };
}

// The suite cannot depend on how long the service or the machine takes. Here the second instance
// always runs behind: each of its operations lets 50 event loop turns pass, and those of the first,
// none. That way the responses of both arrive in another order without adding time of their own.
// Before, it was a real 30 ms per operation, and the test of the delivery that lives briefly spent
// 3.2 of its 5 s on those pauses (ADR 0168). What the tests wait for is said by facts (`crowd`),
// not a pause. With turns, a new pause would no longer fail here for being slow: the test below
// looks at that, which does not depend on the machine. The list is closed: a new line with a clock
// in the suite turns this test red, and whoever adds it has to say here why it cannot wait for a
// fact.
it("las esperas con reloj de la suite de entrega son solo las declaradas", async () => {
  const suite = await readFile(
    new URL("../testing/result-cache-delivery.ts", import.meta.url),
    "utf8",
  );
  const timed = suite
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /\b(sleep|setTimeout|setInterval)\s*[(=]/.test(line));
  expect(timed).toEqual([
    // The function the one below waits with. The five-computation deadline no longer sleeps: it is
    // counted by a clock the test moves (ADR 0168).
    "const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));",
    // A window for what must not happen to happen: if the machine is slow it detects less, it does
    // not fail.
    "await sleep(60);",
    // The late delivery no longer waits with 10 ms turns for it to be deleted: it asserts that the
    // deletion was requested and waits for that operation (ADR 0168).
  ]);
});
describeResultCacheDelivery("en memoria, con la segunda instancia lenta", async () => {
  const clock = createManualClock();
  const cache = createMemoryCache({ now: clock.now });
  return { cache, peer: lagging(cache, 50), clock };
});
