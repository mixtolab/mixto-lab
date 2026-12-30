/**
 * Per-operation deadline of the cache (ADR 0083, "Changes from the review"): an operation that never
 * responds does not leave whoever asked waiting forever. The give-up deadline (3 s) is the test's:
 * if the operation finishes or fails, it is not used.
 */
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { describeCacheConformance } from "../testing/cache-conformance";
import { createManualClock } from "../testing/clock";
import { createDeadlineCache, withDeadline } from "./deadline";
import { createMemoryCache } from "./memory";
import { createPostgresCache } from "./postgres";
import type { Cache } from "./types";

const OPERATION_MS = 150;
const TIMED_OUT = "The storage did not answer in time";
const silent = <T>(): Promise<T> => new Promise<T>(() => {});

/** How it ended: the value, the error message, or "colgada" if the test gave up. */
async function outcomeOf(work: Promise<unknown>, giveUpMs = 3000): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve("colgada"), giveUpMs);
  });
  try {
    return await Promise.race([
      work.then(
        (value) => value,
        (error: unknown) => (error instanceof Error ? error.message : "otro error"),
      ),
      gaveUp,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// With a deadline it is still the same cache: the whole suite passes.
describeCacheConformance(
  "en memoria, con plazo por operación",
  async () => {
    const clock = createManualClock();
    return { cache: createDeadlineCache(createMemoryCache({ now: clock.now }), 60_000), clock };
  },
  { shared: false },
);

describe("plazo por operación de la caché", () => {
  const never: Cache = {
    get: () => silent(),
    set: () => silent(),
    setIfAbsent: () => silent(),
    renewIfOwner: () => silent(),
    releaseIfOwner: () => silent(),
    delete: () => silent(),
    prune: () => silent(),
  };
  const operations: ReadonlyArray<[string, (cache: Cache) => Promise<unknown>]> = [
    ["get", (cache) => cache.get("k")],
    ["set", (cache) => cache.set("k", 1)],
    ["setIfAbsent", (cache) => cache.setIfAbsent("k", "A", { ttlMs: 1000 })],
    ["renewIfOwner", (cache) => cache.renewIfOwner("k", "A", { ttlMs: 1000 })],
    ["releaseIfOwner", (cache) => cache.releaseIfOwner("k", "A")],
    ["delete", (cache) => cache.delete("k")],
  ];

  it.each(operations)(
    "%s: si el adaptador no responde nunca, falla al cumplirse el plazo",
    async (_name, act) => {
      expect(await outcomeOf(act(createDeadlineCache(never, OPERATION_MS)))).toBe(TIMED_OUT);
    },
  );

  it("prune no lleva plazo: borra todo lo vencido y tarda lo que haya que borrar", async () => {
    const cache = createDeadlineCache(never, OPERATION_MS);
    expect(await outcomeOf(cache.prune(), OPERATION_MS * 4)).toBe("colgada");
  });

  it("lo que responde a tiempo pasa igual: el valor, y también el error del adaptador", async () => {
    const failing: Cache = {
      ...createMemoryCache(),
      get: async () => {
        throw new Error("la caché falló");
      },
    };
    const cache = createDeadlineCache(failing, OPERATION_MS);
    await cache.set("k", { a: 1 });
    expect(await outcomeOf(cache.get("k"))).toBe("la caché falló");
    expect(await cache.setIfAbsent("otra", "A")).toBe(true);
  });

  it("lo que responde después del plazo ya no cambia nada para quien dejó de esperar", async () => {
    let answer: (value: boolean) => void = () => {};
    const late = new Promise<boolean>((resolve) => {
      answer = resolve;
    });
    const waited = outcomeOf(withDeadline(late, OPERATION_MS));
    expect(await waited).toBe(TIMED_OUT);
    answer(true);
    expect(await late).toBe(true);
  });
});

describe("plazo por operación con conexiones de verdad", () => {
  let test: TestDatabase;
  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test.drop();
  });

  it("en Postgres, una escritura que espera una fila tomada por otro falla al plazo y no deja esperando", async () => {
    // Another connection takes the row and does not release it: the write stays waiting in the
    // database. Whoever asked stops waiting when the deadline is reached. When the row is free, the
    // write arrives just the same: it stopped being waited for, it was not canceled.
    await test.db.execute(sql`truncate cache_entry`);
    // The deadline goes only on the write that waits for the row: it is the only one that has to
    // expire.
    const cache = createPostgresCache(test.db);
    const timed = createDeadlineCache(cache, 300);
    await cache.set("k", "antes");
    const holder = await test.db.$client.connect();
    try {
      await holder.query("begin");
      await holder.query("select 1 from cache_entry where key = 'k' for update");
      expect(await outcomeOf(timed.set("k", "después"))).toBe(TIMED_OUT);
      // Reading does not wait for the row: it keeps answering, with the previous value.
      expect(await cache.get("k")).toBe("antes");
      await holder.query("rollback");
      for (let attempt = 0; attempt < 300 && (await cache.get("k")) !== "después"; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(await cache.get("k")).toBe("después");
    } finally {
      await holder.query("rollback").catch(() => {});
      holder.release();
    }
  });
});
